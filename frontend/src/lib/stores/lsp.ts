import { create } from "zustand";

export type LspState = "starting" | "ready" | "notFound" | "crashed" | "error" | "stopped";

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
  update: (key: string, patch: Partial<LspServerStatus> & Pick<LspServerStatus, "project" | "serverId" | "label">) => void;
  log: (key: string, line: string) => void;
  forgetProject: (project: string) => void;
};

export function lspKey(project: string, serverId: string) {
  return `${project}\u0000${serverId}`;
}

export const useLsp = create<LspStore>((set) => ({
  servers: {},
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
  forgetProject: (project) =>
    set((state) => ({
      servers: Object.fromEntries(Object.entries(state.servers).filter(([, server]) => server.project !== project)),
    })),
}));
