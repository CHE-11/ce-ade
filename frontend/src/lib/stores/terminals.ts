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
  /** Run this command when the shell starts. Empty for an interactive shell. */
  command: string;
  /** Task name when this terminal was opened for a task. */
  task: string;
};

type TerminalOptions = {
  title?: string;
  command?: string;
  task?: string;
};

type TerminalStore = {
  terminals: TerminalTab[];
  active: Record<string, string>;
  focusNonce: number;
  clearNonce: Record<string, number>;
  add: (project: string, cwd?: string, options?: TerminalOptions) => string;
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
  add: (project, cwd, options) => {
    const owner = projectKey(project);
    const key = newId("term");
    const count = get().terminals.filter((terminal) => terminal.project === owner).length;
    const directory = cwd ?? project;
    const terminal: TerminalTab = {
      key,
      project: owner,
      cwd: directory,
      title: options?.title || (count === 0 && !cwd ? "Terminal" : fileName(directory) || "Terminal"),
      shell: "",
      id: 0,
      exited: false,
      command: options?.command ?? "",
      task: options?.task ?? "",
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
