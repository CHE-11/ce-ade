import { create } from "zustand";
import type { AgentCliAuth, AgentCliStatus, AgentModelQuote, SessionModelCatalog } from "../../../../types/git";
import { agentAdvertisedModels, agentCliAuth, agentCliVersions, listAgentModels, probeAgentModels, updateAgentCli } from "../git-client";

/** Agents already asked for their models since the app started. Re-opening Settings does not probe them twice. */
const probedThisRun = new Set<string>();

type AgentCatalogState = {
  catalog: Record<string, AgentModelQuote[]>;
  probes: Map<string, SessionModelCatalog>;
  applyProbe: (found: SessionModelCatalog) => void;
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
let pendingSessions: Promise<SessionModelCatalog[] | null> | null = null;
let cliOnline: boolean | null = null;

export type ModelUpdate =
  | { kind: "modelCatalog"; catalog: AgentCatalogState["catalog"] }
  | { kind: "modelProbe"; found: SessionModelCatalog };

/** Settings and its owning workbench have separate stores. Forward only successful results. */
export function watchModelUpdates(send: (update: ModelUpdate) => void) {
  return useAgentCatalog.subscribe((state, previous) => {
    if (state.catalog !== previous.catalog) send({ kind: "modelCatalog", catalog: state.catalog });
    if (state.probes !== previous.probes) {
      for (const [agent, found] of state.probes) {
        if (found !== previous.probes.get(agent)) send({ kind: "modelProbe", found });
      }
    }
  });
}

export function receiveModelUpdate(update: ModelUpdate) {
  if (update.kind === "modelProbe") useAgentCatalog.getState().applyProbe(update.found);
  else useAgentCatalog.setState({ catalog: update.catalog, modelsError: null, modelsLoading: false });
}

export const useAgentCatalog = create<AgentCatalogState>((set, get) => ({
  catalog: {},
  probes: new Map(),
  applyProbe: (found) => {
    probedThisRun.add(found.agent);
    set(state => ({
      probes: new Map(state.probes).set(found.agent, found),
      advertised: mergeAdvertised(state.advertised, found),
    }));
  },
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
    for (const agent of names) {
      if (!agent || get().probing.includes(agent)) continue;
      probedThisRun.add(agent);
      set((state) => {
        const nextErrors = { ...state.probeErrors };
        delete nextErrors[agent];
        return {
          probing: state.probing.includes(agent) ? state.probing : [...state.probing, agent],
          probeErrors: nextErrors,
        };
      });
      const previous = get().probes.get(agent);
      void probeAgentModels(agent)
        .then((found) => {
          // Settings may have supplied a newer result while this probe was running.
          if (get().probes.get(agent) === previous) get().applyProbe(found);
        })
        .catch((caught) => {
          if (get().probes.get(agent) !== previous) return;
          probedThisRun.delete(agent);
          if (showErrors) {
            const message = caught instanceof Error ? caught.message : String(caught);
            set((state) => ({
              probeErrors: { ...state.probeErrors, [agent]: message },
            }));
          }
        })
        .finally(() => {
          set((state) => ({
            probing: state.probing.filter((name) => name !== agent),
          }));
        });
    }
  },

  checkAuth: (agent) => {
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
    const state = get();
    if (!refresh && state.loadedOnce && (state.lastOnline || !isOnline)) return pendingSessions ?? Promise.resolve(state.advertised);
    const version = ++catalogVersion;
    set({ loadedOnce: true, lastOnline: isOnline, modelsError: null });
    if (isOnline) {
      set({ modelsLoading: true });
      void listAgentModels(refresh)
        .then((groups) => {
          if (version === catalogVersion && get().catalog === state.catalog) set({ catalog: Object.fromEntries(groups.map((group) => [group.agent, group.models])) });
        })
        .catch((caught) => {
          if (version === catalogVersion && get().catalog === state.catalog) set({ modelsError: caught instanceof Error ? caught.message : String(caught) });
        })
        .finally(() => {
          if (version === catalogVersion) set({ modelsLoading: false });
        });
    } else {
      set({ modelsLoading: false });
    }

    const sessions = agentAdvertisedModels().catch(() => null);
    pendingSessions = sessions;
    void sessions.then((rows) => {
      if (pendingSessions !== sessions) return;
      pendingSessions = null;
      // Session snapshots can predate live probes, including those from Settings.
      let advertised = rows;
      for (const probe of get().probes.values()) advertised = mergeAdvertised(advertised, probe);
      set({ advertised });
    });
    return sessions;
  },

  ensureLoaded: (listed, isOnline) => {
    const sessions = get().ensureModels(isOnline);
    if (cliOnline === isOnline) return;
    cliOnline = isOnline;
    const statuses = agentCliVersions(false, !isOnline).catch(() => [] as AgentCliStatus[]);
    void statuses.then((found) => {
      set({ clis: Object.fromEntries(found.map((status) => [status.agent, status])) });
    });
    if (!isOnline) return;
    void Promise.all([sessions, statuses]).then(([rows, found]) => {
      const installed = new Set(found.map((status) => status.agent));
      const missing = listed.filter(
        (agent) => !probedThisRun.has(agent) && (agent === "codex" || (rows != null && installed.has(agent) && (agent === "cursor" || !rows.some((row) => row.agent === agent)))),
      );
      get().probeMany(missing.filter((agent) => agent !== "codex"), false);
      if (missing.includes("codex")) get().probeProvider("codex", true);
    });
  },

  refreshAll: (listed, isOnline) => {
    cliOnline = isOnline;
    const sessions = get().ensureModels(isOnline, true);
    const statuses = agentCliVersions(true, !isOnline).catch(() => [] as AgentCliStatus[]);
    void statuses.then((found) => {
      set({ clis: Object.fromEntries(found.map((status) => [status.agent, status])) });
    });
    const version = catalogVersion;
    void sessions.then(() => {
      if (version !== catalogVersion) return;
      get().probeMany(listed, true);
    });
  },
}));
