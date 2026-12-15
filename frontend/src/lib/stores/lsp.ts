import { create } from "zustand";
import { projectKey } from "../paths";
import { normalizePath } from "../tree";

export type LspState = "starting" | "ready" | "notFound" | "crashed" | "error" | "stopped";

export type LspFileDiagnostic = {
  project: string;
  serverId: string;
  path: string;
  uri: string;
  severity: "error" | "warning" | "info" | "hint";
  line: number;
  column: number;
  source: string | null;
  code: string | null;
  message: string;
};

export type LspServerStatus = {
  key: string;
  project: string;
  serverId: string;
  label: string;
  state: LspState;
  /** Why the server is not ready, or what it last reported. */
  message: string | null;
  /** Work the server reports through `$/progress`, such as indexing. */
  progress: string | null;
  logs: string[];
};

const LOG_LIMIT = 200;

type LspStore = {
  servers: Record<string, LspServerStatus>;
  diagnostics: Record<string, LspFileDiagnostic[]>;
  update: (key: string, patch: Partial<LspServerStatus> & Pick<LspServerStatus, "project" | "serverId" | "label">) => void;
  log: (key: string, line: string) => void;
  setDiagnostics: (project: string, serverId: string, path: string, items: LspFileDiagnostic[]) => void;
  clearServerDiagnostics: (project: string, serverId: string) => void;
  forgetProject: (project: string) => void;
};

export function lspKey(project: string, serverId: string) {
  return `${project}\u0000${serverId}`;
}

export function lspDiagnosticsKey(project: string, path: string) {
  return `${projectKey(project)}\u0000${normalizePath(path)}`;
}

export const useLsp = create<LspStore>((set) => ({
  servers: {},
  diagnostics: {},
  update: (key, patch) =>
    set((state) => {
      const current = state.servers[key] ?? { key, state: "starting", message: null, progress: null, logs: [] };
      const next: LspServerStatus = { ...current, ...patch, key };
      return { servers: { ...state.servers, [key]: next } };
    }),
  log: (key, line) =>
    set((state) => {
      const current = state.servers[key];
      if (!current) return state;
      const logs = [...current.logs, line].slice(-LOG_LIMIT);
      return { servers: { ...state.servers, [key]: { ...current, logs } } };
    }),
  setDiagnostics: (project, serverId, path, items) =>
    set((state) => {
      const key = lspDiagnosticsKey(project, path);
      const existing = state.diagnostics[key] ?? [];
      const kept = existing.filter((item) => item.serverId !== serverId);
      const merged = [...kept, ...items];
      if (merged.length === 0) {
        if (!(key in state.diagnostics)) return state;
        const next = { ...state.diagnostics };
        delete next[key];
        return { diagnostics: next };
      }
      return { diagnostics: { ...state.diagnostics, [key]: merged } };
    }),
  clearServerDiagnostics: (project, serverId) =>
    set((state) => {
      const prefix = `${projectKey(project)}\u0000`;
      const next: Record<string, LspFileDiagnostic[]> = {};
      let changed = false;
      for (const [key, list] of Object.entries(state.diagnostics)) {
        if (!key.startsWith(prefix)) {
          next[key] = list;
          continue;
        }
        const kept = list.filter((item) => item.serverId !== serverId);
        if (kept.length !== list.length) changed = true;
        if (kept.length > 0) next[key] = kept;
      }
      return changed ? { diagnostics: next } : state;
    }),
  forgetProject: (project) =>
    set((state) => {
      const prefix = `${projectKey(project)}\u0000`;
      return {
        servers: Object.fromEntries(Object.entries(state.servers).filter(([, server]) => server.project !== project)),
        diagnostics: Object.fromEntries(Object.entries(state.diagnostics).filter(([key]) => !key.startsWith(prefix))),
      };
    }),
}));
