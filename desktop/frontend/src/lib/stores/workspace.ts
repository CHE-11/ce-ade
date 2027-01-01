import { coalesceRefresh } from "../runtime/task-config";
import { create } from "zustand";
import type {
  ValidationCheckResult,
  ValidationProgressEvent,
  WorkspaceProfile,
} from "../../../../types/workbench";
import {
  diagnosticFingerprint,
  diffDiagnosticsBaseline,
} from "../agent/diagnostics";
import { collectProjectDiagnostics } from "../agent/diagnostics-store";
import {
  buildAdeJsonTemplate,
  computeVerificationOutcome,
  hasYamlTasks,
  recommendValidationChecks,
  selectValidationChecks,
  summarizeVerification,
  type SessionVerification,
} from "../agent/validation-policy";
import { newId, projectKey } from "../paths";
import { messageOf } from "../tree";
import {
  onValidationProgress,
  statPath,
  validationCancel,
  validationRun,
  workspaceDiscover,
  writeTextFile,
} from "../workbench-client";
import { readState, writeState } from "../workspace-state";
import { useEditor } from "./editor";

const refreshDiscovery = coalesceRefresh();

export type ValidationPrefs = {
  autoValidate: boolean;
  autoFix: boolean;
  maxRetries: number;
  selectedCheckIds: string[] | null;
};

const DEFAULT_PREFS: ValidationPrefs = {
  autoValidate: true,
  autoFix: false,
  maxRetries: 2,
  selectedCheckIds: null,
};

function prefsKey(project: string) {
  return `ade-validation-prefs:${projectKey(project)}`;
}

export function loadValidationPrefs(project: string, profile?: WorkspaceProfile): ValidationPrefs {
  const saved = readState<Partial<ValidationPrefs> | null>(prefsKey(project), null);
  return {
    autoValidate: saved?.autoValidate ?? DEFAULT_PREFS.autoValidate,
    autoFix: saved?.autoFix ?? profile?.validation.autoFix ?? DEFAULT_PREFS.autoFix,
    maxRetries: saved?.maxRetries ?? profile?.validation.maxRetries ?? DEFAULT_PREFS.maxRetries,
    selectedCheckIds: Array.isArray(saved?.selectedCheckIds) ? saved.selectedCheckIds : null,
  };
}

let pumpStarted = false;
function ensureValidationPump() {
  if (pumpStarted) return;
  pumpStarted = true;
  void onValidationProgress((event) => {
    useWorkspace.getState().applyProgress(event);
  });
}

type WorkspaceStore = {
  profiles: Record<string, WorkspaceProfile>;
  loading: Record<string, boolean>;
  errors: Record<string, string | null>;
  prefs: Record<string, ValidationPrefs>;
  verifications: Record<string, SessionVerification>;
  baselines: Record<string, Set<string>>;
  discover: (project: string, force?: boolean) => Promise<WorkspaceProfile | null>;
  getPrefs: (project: string) => ValidationPrefs;
  setPrefs: (project: string, patch: Partial<ValidationPrefs>) => void;
  captureBaseline: (project: string, sessionKey: string) => void;
  runChecks: (
    project: string,
    sessionKey: string,
    options?: { editedFiles?: string[]; turnId?: string | null; attempt?: number; checkIds?: string[] },
  ) => Promise<SessionVerification | null>;
  cancelChecks: (sessionKey: string) => Promise<void>;
  clearVerification: (sessionKey: string) => void;
  applyProgress: (event: ValidationProgressEvent) => void;
  openOrCreateAdeConfig: (project: string) => Promise<void>;
};

export const useWorkspace = create<WorkspaceStore>((set, get) => ({
  profiles: {},
  loading: {},
  errors: {},
  prefs: {},
  verifications: {},
  baselines: {},
  discover: async (project, force = false) => {
    ensureValidationPump();
    const key = projectKey(project);
    const existing = get().profiles[key];
    if (existing && !force && !get().loading[key]) return existing;
    await refreshDiscovery(key, async () => {
      set((state) => ({
        loading: { ...state.loading, [key]: true },
        errors: { ...state.errors, [key]: null },
      }));
      try {
        const profile = await workspaceDiscover(project);
        set((state) => ({
          profiles: { ...state.profiles, [key]: profile },
          prefs: state.prefs[key] ? state.prefs : { ...state.prefs, [key]: loadValidationPrefs(project, profile) },
          loading: { ...state.loading, [key]: false },
        }));
      } catch (caught) {
        set((state) => ({
          loading: { ...state.loading, [key]: false },
          errors: { ...state.errors, [key]: messageOf(caught) },
        }));
      }
    });
    return get().errors[key] ? null : get().profiles[key] ?? null;
  },
  getPrefs: (project) => {
    const key = projectKey(project);
    return get().prefs[key] ?? loadValidationPrefs(project, get().profiles[key]);
  },
  setPrefs: (project, patch) => {
    const key = projectKey(project);
    const next = { ...get().getPrefs(project), ...patch };
    writeState(prefsKey(project), next);
    set((state) => ({
      prefs: { ...state.prefs, [key]: next },
    }));
  },
  captureBaseline: (project, sessionKey) => {
    const current = collectProjectDiagnostics(project);
    const fps = new Set(current.filter((d) => d.severity === "error").map(diagnosticFingerprint));
    set((state) => ({
      baselines: { ...state.baselines, [sessionKey]: fps },
    }));
  },
  runChecks: async (project, sessionKey, options = {}) => {
    ensureValidationPump();
    const profile = await get().discover(project);
    if (!profile) return null;

    const prefs = get().getPrefs(project);
    const editedFiles = options.editedFiles ?? [];
    if (options.turnId != null && hasYamlTasks(profile)) return null;
    const ids = options.checkIds ?? prefs.selectedCheckIds;
    const specs = ids == null && hasYamlTasks(profile)
      ? recommendValidationChecks(profile, editedFiles)
      : selectValidationChecks(profile, editedFiles, ids, options.checkIds != null || options.turnId == null);
    if (specs.length === 0) return null;

    const runId = newId("val");
    const startedAt = Date.now();
    const attempt = options.attempt ?? 0;

    const initialChecks: ValidationCheckResult[] = specs.map((spec) => ({
      id: spec.id,
      name: spec.name,
      command: spec.command,
      cwd: spec.cwd,
      status: "pending",
      exitCode: null,
      durationMs: 0,
      output: "",
      summary: "Queued",
      diagnosticCount: 0,
    }));

    const initial: SessionVerification = {
      project,
      runId,
      turnId: options.turnId ?? null,
      status: "running",
      attempt,
      maxRetries: prefs.maxRetries,
      startedAt,
      durationMs: 0,
      editedFiles,
      checks: initialChecks,
      newLspErrors: [],
      preExistingLspCount: 0,
      summary: summarizeVerification("running", initialChecks, []),
    };

    set((state) => ({
      verifications: { ...state.verifications, [sessionKey]: initial },
    }));

    try {
      const result = await validationRun({
        runId,
        project,
        checks: specs,
        maxConcurrency: 2,
      });

      const currentDiag = collectProjectDiagnostics(project);
      const baseline = get().baselines[sessionKey] ?? new Set<string>();
      const { newErrors, preExistingCount } = diffDiagnosticsBaseline(
        baseline,
        currentDiag,
        editedFiles.length ? editedFiles : undefined,
      );

      const status = computeVerificationOutcome(result, newErrors);
      const finalState: SessionVerification = {
        project,
        runId,
        turnId: options.turnId ?? null,
        status,
        attempt,
        maxRetries: prefs.maxRetries,
        startedAt,
        durationMs: result.durationMs,
        editedFiles,
        checks: result.checks,
        newLspErrors: newErrors,
        preExistingLspCount: preExistingCount,
        summary: summarizeVerification(status, result.checks, newErrors),
      };

      set((state) => {
        if (state.verifications[sessionKey]?.runId !== runId) return state;
        return { verifications: { ...state.verifications, [sessionKey]: finalState } };
      });
      return finalState;
    } catch (caught) {
      const failedState: SessionVerification = {
        ...initial,
        status: "inconclusive",
        durationMs: Date.now() - startedAt,
        summary: messageOf(caught) || "Validation runner failed to execute.",
      };
      set((state) => {
        if (state.verifications[sessionKey]?.runId !== runId) return state;
        return { verifications: { ...state.verifications, [sessionKey]: failedState } };
      });
      return failedState;
    }
  },
  cancelChecks: async (sessionKey) => {
    const current = get().verifications[sessionKey];
    if (!current || current.status !== "running") return;
    await validationCancel(current.runId).catch(() => undefined);
  },
  clearVerification: (sessionKey) => {
    set((state) => {
      if (!(sessionKey in state.verifications)) return state;
      const next = { ...state.verifications };
      delete next[sessionKey];
      return { verifications: next };
    });
  },
  applyProgress: (event) => {
    set((state) => {
      let updatedKey: string | null = null;
      let existing: SessionVerification | null = null;
      for (const [k, v] of Object.entries(state.verifications)) {
        if (v.runId === event.runId && v.status === "running") {
          updatedKey = k;
          existing = v;
          break;
        }
      }
      if (!updatedKey || !existing) return state;
      const checks = existing.checks.map((item) => (item.id === event.check.id ? event.check : item));
      return {
        verifications: {
          ...state.verifications,
          [updatedKey]: {
            ...existing,
            checks,
            summary: summarizeVerification("running", checks, existing.newLspErrors),
          },
        },
      };
    });
  },
  openOrCreateAdeConfig: async (project) => {
    const profile = await get().discover(project);
    const targetPath = profile?.configFile ?? ".ce-ade/ade.json";
    const stat = await statPath(project, targetPath);
    if (!stat.exists && profile) {
      await writeTextFile({
        project,
        path: targetPath,
        text: buildAdeJsonTemplate(profile),
        encoding: "utf-8",
        eol: "lf",
        expectedMtimeMs: null,
      });
      await get().discover(project, true);
    }
    useEditor.getState().openFile(targetPath);
  },
}));
