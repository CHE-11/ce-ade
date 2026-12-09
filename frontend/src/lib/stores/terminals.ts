import { create } from "zustand";
import { fileName, newId, projectKey } from "../paths";

export type TerminalTab = {
  key: string;
  /** `projectKey` of the project that owns the terminal. */
  project: string;
  cwd: string;
  title: string;
  shell: string;
  id: number;
  exited: boolean;
};

type TerminalStore = {
  terminals: TerminalTab[];
  active: Record<string, string>;
  focusNonce: number;
  clearNonce: Record<string, number>;
  add: (project: string, cwd?: string) => string;
  remove: (key: string) => void;
  activate: (project: string, key: string) => void;
  opened: (key: string, id: number, shell: string) => void;
  exited: (key: string) => void;
  clear: (key: string) => void;
  focus: () => void;
};

export const useTerminals = create<TerminalStore>((set, get) => ({
  terminals: [],
  active: {},
  focusNonce: 0,
  clearNonce: {},
  add: (project, cwd) => {
    const owner = projectKey(project);
    const key = newId("term");
    const count = get().terminals.filter((terminal) => terminal.project === owner).length;
    const directory = cwd ?? project;
    const terminal: TerminalTab = {
      key,
      project: owner,
      cwd: directory,
      title: count === 0 && !cwd ? "Terminal" : fileName(directory) || "Terminal",
      shell: "",
      id: 0,
      exited: false,
    };
    set({ terminals: [...get().terminals, terminal], active: { ...get().active, [owner]: key }, focusNonce: get().focusNonce + 1 });
    return key;
  },
  remove: (key) => {
    const terminal = get().terminals.find((item) => item.key === key);
    if (!terminal) return;
    const terminals = get().terminals.filter((item) => item.key !== key);
    const active = { ...get().active };
    if (active[terminal.project] === key) {
      const sibling = terminals.filter((item) => item.project === terminal.project).at(-1);
      if (sibling) active[terminal.project] = sibling.key;
      else delete active[terminal.project];
    }
    set({ terminals, active });
  },
  activate: (project, key) => set({ active: { ...get().active, [projectKey(project)]: key }, focusNonce: get().focusNonce + 1 }),
  opened: (key, id, shell) =>
    set({
      terminals: get().terminals.map((item) => (item.key === key ? { ...item, id, shell, exited: false } : item)),
    }),
  exited: (key) => set({ terminals: get().terminals.map((item) => (item.key === key ? { ...item, exited: true } : item)) }),
  clear: (key) => set({ clearNonce: { ...get().clearNonce, [key]: (get().clearNonce[key] ?? 0) + 1 } }),
  focus: () => set({ focusNonce: get().focusNonce + 1 }),
}));
