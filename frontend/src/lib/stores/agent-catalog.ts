import { create } from "zustand";
import type { AgentCliAuth, AgentCliStatus, AgentModelQuote, SessionModelCatalog } from "../../../../types/git";
import { agentAdvertisedModels, agentCliAuth, agentCliVersions, listAgentModels, probeAgentModels, updateAgentCli } from "../git-client";

/** Agents already asked for their models since the app started. Re-opening Settings does not probe them twice. */
const probedThisRun = new Set<string>();

type AgentCatalogState = {
  catalog: Record<string, AgentModelQuote[]>;
  advertised: SessionModelCatalog[] | null;
  clis: Record<string, AgentCliStatus>;
  auth: Record<string, AgentCliAuth>;
  authErrors: Record<string, string>;
  authChecking: string[];
  probing: string[];
  probeErrors: Record<string, string>;
  updating: string[];
  updateErrors: Record<string, string>;
  modelsLoading: boolean;
  modelsError: string | null;
  loadedOnce: boolean;
  lastOnline: boolean | null;
  ensureModels: (online: boolean, refresh?: boolean) => Promise<SessionModelCatalog[] | null>;
  ensureLoaded: (listed: readonly string[], isOnline: boolean) => void;
  refreshAll: (listed: readonly string[], isOnline: boolean) => void;
  probeProvider: (agent: string, showErrors?: boolean) => void;
  probeMany: (names: readonly string[], showErrors: boolean) => void;
  checkAuth: (agent: string) => void;
  updateCli: (agent: string) => void;
};

function mergeAdvertised(current: SessionModelCatalog[] | null, found: SessionModelCatalog): SessionModelCatalog[] {
  return [
    found,
    ...(current ?? []).filter((row) =>
      found.agent === "cursor" ? row.agent !== found.agent : !(row.agent === found.agent && row.session === found.session),
    ),
  ];
}

let catalogVersion = 0;
let scopeVersion = 0;
let runtime: "acpx" | "paseo" | undefined;
let project: string | null = null;

export function selectCatalog(next: "acpx" | "paseo", root: string | null) {
  if (runtime === next && project === root) return;
  runtime = next;
  project = root;
  scopeVersion++;
  catalogVersion++;
  cliOnline = null;
  pendingSessions = null;
  probedThisRun.clear();
  useAgentCatalog.setState(useAgentCatalog.getInitialState());
}
let pendingSessions: Promise<SessionModelCatalog[] | null> | null = null;
let cliOnline: boolean | null = null;

export const useAgentCatalog = create<AgentCatalogState>((set, get) => ({
  catalog: {},
  advertised: null,
  clis: {},
  auth: {},
  authErrors: {},
  authChecking: [],
  probing: [],
  probeErrors: {},
  updating: [],
  updateErrors: {},
  modelsLoading: false,
  modelsError: null,
  loadedOnce: false,
  lastOnline: null,

  probeProvider: (agent, showErrors = true) => {
    get().probeMany([agent], showErrors);
  },

  probeMany: (names, showErrors) => {
    if (!runtime) return;
    const scope = scopeVersion;
    if (runtime === "paseo") names = names.filter(name => name === "codex" && project);
    for (const agent of names) {
      if (!agent) continue;
      probedThisRun.add(agent);
      set((state) => {
        const nextErrors = { ...state.probeErrors };
        delete nextErrors[agent];
        return {
          probing: state.probing.includes(agent) ? state.probing : [...state.probing, agent],
          probeErrors: nextErrors,
        };
      });
      void probeAgentModels(agent, project)
        .then((found) => {
          if (scope !== scopeVersion) return;
          set((state) => ({
            advertised: mergeAdvertised(state.advertised, found),
          }));
        })
        .catch((caught) => {
          if (scope !== scopeVersion) return;
          probedThisRun.delete(agent);
          if (showErrors) {
            const message = caught instanceof Error ? caught.message : String(caught);
            set((state) => ({
              probeErrors: { ...state.probeErrors, [agent]: message },
            }));
          }
        })
        .finally(() => {
          if (scope !== scopeVersion) return;
          set((state) => ({
            probing: state.probing.filter((name) => name !== agent),
          }));
        });
    }
  },

  checkAuth: (agent) => {
    if (runtime !== "acpx") return;
    if (!agent) return;
    set((state) => {
      const nextErrors = { ...state.authErrors };
      delete nextErrors[agent];
      return {
        authChecking: state.authChecking.includes(agent) ? state.authChecking : [...state.authChecking, agent],
        authErrors: nextErrors,
      };
    });
    void agentCliAuth(agent)
      .then((result) => {
        set((state) => ({
          auth: { ...state.auth, [agent]: result },
        }));
      })
      .catch((caught) => {
        const message = caught instanceof Error ? caught.message : String(caught);
        set((state) => ({
          authErrors: { ...state.authErrors, [agent]: message },
        }));
      })
      .finally(() => {
        set((state) => ({
          authChecking: state.authChecking.filter((name) => name !== agent),
        }));
      });
  },

  updateCli: (agent) => {
    if (!agent || get().updating.includes(agent)) return;
    set((state) => {
      const nextErrors = { ...state.updateErrors };
      delete nextErrors[agent];
      return {
        updating: [...state.updating, agent],
        updateErrors: nextErrors,
      };
    });
    void updateAgentCli(agent)
      .catch((caught) => {
        const message = caught instanceof Error ? caught.message : String(caught);
        set((state) => ({
          updateErrors: { ...state.updateErrors, [agent]: message },
        }));
      })
      .finally(() => {
        set((state) => ({
          updating: state.updating.filter((name) => name !== agent),
        }));
      });
  },

  ensureModels: (isOnline, refresh = false) => {
    if (!runtime) return Promise.resolve(null);
    const state = get();
    if (!refresh && state.loadedOnce && (state.lastOnline || !isOnline)) return pendingSessions ?? Promise.resolve(state.advertised);
    const version = ++catalogVersion;
    set({ loadedOnce: true, lastOnline: isOnline, modelsError: null });
    if (isOnline) {
      set({ modelsLoading: true });
      void listAgentModels(refresh)
        .then((groups) => {
          if (version === catalogVersion) set({ catalog: Object.fromEntries(groups.map((group) => [group.agent, group.models])) });
        })
        .catch((caught) => {
          if (version === catalogVersion) set({ modelsError: caught instanceof Error ? caught.message : String(caught) });
        })
        .finally(() => {
          if (version === catalogVersion) set({ modelsLoading: false });
        });
    } else {
      set({ modelsLoading: false });
    }

    const sessions = agentAdvertisedModels(project).catch(error => {
      if (version === catalogVersion && runtime === "paseo") set({ modelsError: String(error) });
      return null;
    });
    pendingSessions = sessions;
    void sessions.then((rows) => {
      if (pendingSessions !== sessions) return;
      pendingSessions = null;
      // The composer may already have probed account tiers before Settings opened.
      set(state => {
        const probe = state.advertised?.find(row => row.agent === "codex" && row.session === "ce-ade-models" && !row.cwd);
        return { advertised: probe ? mergeAdvertised(rows, probe) : rows };
      });
    });
    return sessions;
  },

  ensureLoaded: (listed, isOnline) => {
    const sessions = get().ensureModels(isOnline);
    if (runtime !== "acpx" || cliOnline === isOnline) return;
    const scope = scopeVersion;
    cliOnline = isOnline;
    const statuses = agentCliVersions(false, !isOnline).catch(() => [] as AgentCliStatus[]);
    void statuses.then((found) => {
      if (scope !== scopeVersion) return;
      set({ clis: Object.fromEntries(found.map((status) => [status.agent, status])) });
    });
    if (!isOnline) return;
    void Promise.all([sessions, statuses]).then(([rows, found]) => {
      if (scope !== scopeVersion) return;
      const installed = new Set(found.map((status) => status.agent));
      const missing = listed.filter(
        (agent) => !probedThisRun.has(agent) && (agent === "codex" || (rows != null && installed.has(agent) && (agent === "cursor" || !rows.some((row) => row.agent === agent)))),
      );
      get().probeMany(missing.filter((agent) => agent !== "codex"), false);
      if (missing.includes("codex")) get().probeProvider("codex", true);
    });
  },

  refreshAll: (listed, isOnline) => {
    if (runtime !== "acpx") { get().probeMany(listed, true); return; }
    const scope = scopeVersion;
    cliOnline = isOnline;
    const sessions = get().ensureModels(isOnline, true);
    const statuses = agentCliVersions(true, !isOnline).catch(() => [] as AgentCliStatus[]);
    void statuses.then((found) => {
      if (scope !== scopeVersion) return;
      set({ clis: Object.fromEntries(found.map((status) => [status.agent, status])) });
    });
    const version = catalogVersion;
    void sessions.then(() => {
      if (version !== catalogVersion) return;
      get().probeMany(listed, true);
    });
  },
}));
