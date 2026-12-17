import { create } from "zustand";
import type { TaskEnvVar } from "../../../../types/workbench";
import { fileName, newId, projectKey, projectOwner } from "../paths";

/** Panes one split group can hold side by side. */
export const MAX_SPLIT_PANES = 4;

export type TerminalTab = {
  key: string;
  sessionKey?: string;
  /** Shared only by successive sessions in this tab. Never replay control sequences. */
  history?: { text: string };
  /** `projectKey` of the project that owns the terminal. */
  project: string;
  projectId?: string;
  cwd: string;
  title: string;
  /** Profile id or program to start. Empty uses the platform shell. */
  program: string;
  shell: string;
  id: number;
  exited: boolean;
  /** Run this command when the shell starts. Empty for an interactive shell. */
  command: string;
  /** Task name when this terminal was opened for a task. */
  task: string;
  /** Backend run to attach when the task came from the agent. */
  taskRunId?: number;
  /** A background task, such as a dev server, that is meant to keep running. */
  longRunning: boolean;
  /** Split group. Tabs in the same group show side by side. A lone tab's group is its own key. */
  group: string;
  env: TaskEnvVar[];
  /** The tab reports ready once its output matches this pattern. */
  readyPattern: string;
  ready: boolean;
  exitCode: number | null;
  /** Task color for the tab dot. Empty for a plain shell. */
  color: string;
};

type TerminalOptions = {
  clear?: boolean;
  title?: string;
  /** Profile id or program name. Empty uses the platform shell. */
  shell?: string;
  command?: string;
  task?: string;
  taskRunId?: number;
  /** Background task, such as a dev server, that is meant to keep running. */
  longRunning?: boolean;
  /** Join this split group, by name. Tabs with the same name in one project share a group. */
  group?: string;
  env?: TaskEnvVar[];
  readyPattern?: string;
  color?: string;
  /** Leave the active tab alone. */
  background?: boolean;
};

export type TerminalGroup = {
  id: string;
  tabs: TerminalTab[];
};

type TerminalStore = {
  terminals: TerminalTab[];
  active: Record<string, string>;
  focusNonce: number;
  clearNonce: Record<string, number>;
  /** Pane widths per split group, as fractions in tab order. */
  paneSizes: Record<string, number[]>;
  add: (project: string, cwd?: string, options?: TerminalOptions) => string;
  /** Opens a new shell beside `key`, in the same split group. */
  split: (key: string) => string | null;
  /** Moves `key` into the split group that contains `targetKey`. */
  join: (key: string, targetKey: string) => void;
  /** Moves `key` out of its split group into a group of its own. */
  unsplit: (key: string) => void;
  reorder: (key: string, targetKey: string, after: boolean) => void;
  resizePanes: (group: string, sizes: number[]) => void;
  restartShell: (key: string) => void;
  remove: (key: string) => void;
  activate: (project: string, key: string, focus?: boolean) => void;
  opened: (key: string, id: number, shell: string) => void;
  exited: (key: string, code?: number | null) => void;
  ready: (key: string) => void;
  clear: (key: string) => void;
  focus: () => void;
};

type TerminalStatusSource = Pick<TerminalTab, "exited" | "exitCode"> & (
  | Pick<TerminalTab, "ready" | "id" | "task" | "command">
  | { shell: string; hasCommand: boolean }
);

export function terminalStatus(tab: TerminalStatusSource) {
  const opened = "hasCommand" in tab ? tab.shell : tab.id;
  if (tab.exited) {
    if (tab.exitCode == null) return opened ? "Exited" : "Failed to start";
    return tab.exitCode === 0 ? "Complete" : `Failed (${tab.exitCode})` as const;
  }
  if ("ready" in tab && tab.ready) return "Ready";
  if (!opened) return "Starting";
  const busy = "hasCommand" in tab ? tab.hasCommand : tab.task || tab.command.trim();
  return busy ? "Running" : "Idle";
}

export type TerminalStatus = ReturnType<typeof terminalStatus> | "Saved";

const terminalPriority = ["Failed", "Running", "Starting", "Ready", "Complete", "Idle", "Exited", "Saved"] as const;

export function summarizeTerminals(statuses: readonly TerminalStatus[]) {
  if (!statuses.length) return null;
  const counts = new Map<string, number>();
  for (const status of statuses) {
    const key = status.startsWith("Failed") ? "Failed" : status;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const present = terminalPriority.filter(key => counts.has(key));
  const label = statuses.length === 1
    ? `Terminal · ${statuses[0]}`
    : `Terminals · ${present.map(key => `${counts.get(key)} ${key.toLowerCase()}`).join(", ")}`;
  return { status: present[0], label };
}

export function terminalLabel(terminal: TerminalTab) {
  const title = terminal.title.trim() || "Terminal";
  const name = terminal.shell ? fileName(terminal.shell).replace(/\.exe$/i, "") : "";
  if (!name || title.toLowerCase().includes(name.toLowerCase())) return title;
  return `${name} · ${title}`;
}

export function namedGroup(owner: string, name: string) {
  return `${owner}\ngroup:${name}`;
}

/** Split groups of one project's tabs, in the order their first tab appears. */
export function terminalGroups(tabs: TerminalTab[]): TerminalGroup[] {
  const groups: TerminalGroup[] = [];
  const byId = new Map<string, TerminalGroup>();
  for (const tab of tabs) {
    let group = byId.get(tab.group);
    if (!group) {
      group = { id: tab.group, tabs: [] };
      byId.set(tab.group, group);
      groups.push(group);
    }
    group.tabs.push(tab);
  }
  return groups;
}

/** Fractions for `count` panes. Saved sizes are used only when they still fit the group. */
export function paneFractions(saved: number[] | undefined, count: number) {
  if (saved && saved.length === count && saved.every((size) => size > 0)) {
    const total = saved.reduce((sum, size) => sum + size, 0);
    return saved.map((size) => size / total);
  }
  return Array.from({ length: count }, () => 1 / count);
}

function terminalProgram(value: string | undefined) {
  return (value ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 260);
}

function lastIndexOfGroup(terminals: TerminalTab[], group: string) {
  for (let index = terminals.length - 1; index >= 0; index -= 1) {
    if (terminals[index]?.group === group) return index;
  }
  return -1;
}

function groupSize(terminals: TerminalTab[], group: string) {
  return terminals.filter((item) => item.group === group).length;
}

function withoutSizes(sizes: Record<string, number[]>, ...groups: string[]) {
  const next = { ...sizes };
  for (const group of groups) delete next[group];
  return next;
}

export const useTerminals = create<TerminalStore>((set, get) => ({
  terminals: [],
  active: {},
  focusNonce: 0,
  clearNonce: {},
  paneSizes: {},
  add: (project, cwd, options) => {
    const owner = projectKey(project);
    const previous = options?.task
      ? get().terminals.find((tab) => tab.project === owner && tab.task === options.task)
      : undefined;
    if (previous && options?.taskRunId != null && (previous.taskRunId ?? 0) >= options.taskRunId) return previous.key;
    const key = previous?.key ?? newId("term");
    const count = get().terminals.filter((terminal) => terminal.project === owner).length;
    const directory = cwd ?? project;
    const wanted = options?.group ? namedGroup(owner, options.group) : "";
    const group = (previous && (!wanted || previous.group === wanted || previous.group !== key) ? previous.group : undefined) ?? (wanted && groupSize(get().terminals, wanted) < MAX_SPLIT_PANES ? wanted : key);
    const terminal: TerminalTab = {
      key,
      history: options?.task ? (!options.clear && previous?.history || { text: "" }) : undefined,
      sessionKey: previous ? newId("session") : key,
      project: owner,
      projectId: projectOwner(project),
      cwd: directory,
      title: options?.title || (count === 0 && !cwd ? "Terminal" : fileName(directory) || "Terminal"),
      program: terminalProgram(options?.shell),
      shell: "",
      id: 0,
      exited: false,
      command: options?.command ?? "",
      task: options?.task ?? "",
      taskRunId: options?.taskRunId,
      longRunning: options?.longRunning ?? false,
      group,
      env: options?.env ?? [],
      readyPattern: options?.readyPattern ?? "",
      ready: false,
      exitCode: null,
      color: options?.color ?? "",
    };
    const terminals = [...get().terminals];
    const lastInGroup = lastIndexOfGroup(terminals, group);
    if (previous) terminals[terminals.indexOf(previous)] = terminal;
    else if (lastInGroup >= 0) terminals.splice(lastInGroup + 1, 0, terminal);
    else terminals.push(terminal);
    const keepActive = options?.background && get().active[owner] && get().active[owner] !== key;
    // A replacement session mounts a fresh view. Don't replay the old tab's focus request.
    const focusNonce = options?.background ? 0 : get().focusNonce + 1;
    set({
      terminals,
      active: keepActive ? get().active : { ...get().active, [owner]: key },
      focusNonce: keepActive ? get().focusNonce : focusNonce,
      paneSizes: previous ? get().paneSizes : withoutSizes(get().paneSizes, group),
    });
    return key;
  },
  split: (key) => {
    const source = get().terminals.find((item) => item.key === key);
    if (!source || groupSize(get().terminals, source.group) >= MAX_SPLIT_PANES) return null;
    const next = newId("term");
    const terminal: TerminalTab = {
      key: next,
      project: source.project,
      projectId: source.projectId,
      cwd: source.cwd,
      title: fileName(source.cwd) || "Terminal",
      program: source.program,
      shell: "",
      id: 0,
      exited: false,
      command: "",
      task: "",
      longRunning: false,
      group: source.group,
      env: [],
      readyPattern: "",
      ready: false,
      exitCode: null,
      color: "",
    };
    const terminals = [...get().terminals];
    const index = terminals.findIndex((item) => item.key === key);
    terminals.splice(index + 1, 0, terminal);
    set({
      terminals,
      active: { ...get().active, [source.project]: next },
      focusNonce: get().focusNonce + 1,
      paneSizes: withoutSizes(get().paneSizes, source.group),
    });
    return next;
  },
  join: (key, targetKey) => {
    const source = get().terminals.find((item) => item.key === key);
    const target = get().terminals.find((item) => item.key === targetKey);
    if (!source || !target || source.key === target.key || source.project !== target.project || source.group === target.group) return;
    if (groupSize(get().terminals, target.group) >= MAX_SPLIT_PANES) return;
    const terminals = get().terminals.filter((item) => item.key !== key);
    const index = terminals.findIndex((item) => item.key === targetKey);
    terminals.splice(index + 1, 0, { ...source, group: target.group });
    set({ terminals, paneSizes: withoutSizes(get().paneSizes, source.group, target.group) });
  },
  unsplit: (key) => {
    const source = get().terminals.find((item) => item.key === key);
    if (!source || source.group === key || groupSize(get().terminals, source.group) < 2) return;
    const terminals = get().terminals.filter((item) => item.key !== key);
    const lastInGroup = lastIndexOfGroup(terminals, source.group);
    terminals.splice(lastInGroup + 1, 0, { ...source, group: key });
    set({ terminals, paneSizes: withoutSizes(get().paneSizes, source.group) });
  },
  reorder: (key, targetKey, after) => {
    const { terminals } = get();
    const source = terminals.find((tab) => tab.key === key);
    const target = terminals.find((tab) => tab.key === targetKey);
    if (!source || !target || source === target || source.project !== target.project) return;

    // Reorder individual panes within a split, or move the entire split between groups.
    const within = source.group === target.group;
    const moving = (tab: TerminalTab) => within ? tab === source : tab.group === source.group;
    const rest = terminals.filter((tab) => !moving(tab));
    const index = within
      ? rest.indexOf(target)
      : after
        ? lastIndexOfGroup(rest, target.group)
        : rest.findIndex((tab) => tab.group === target.group);
    rest.splice(index + Number(after), 0, ...terminals.filter(moving));
    set({ terminals: rest });
  },
  resizePanes: (group, sizes) => set({ paneSizes: { ...get().paneSizes, [group]: sizes } }),
  restartShell: (key) => set((state) => ({
    terminals: state.terminals.map((tab) => tab.key === key && !tab.task
      ? { ...tab, sessionKey: newId("session"), id: 0, shell: "", ready: false, exited: false, exitCode: null }
      : tab),
  })),
  remove: (key) => {
    const terminal = get().terminals.find((item) => item.key === key);
    if (!terminal) return;
    const terminals = get().terminals.filter((item) => item.key !== key);
    const active = { ...get().active };
    if (active[terminal.project] === key) {
      const groupmate = terminals.find((item) => item.group === terminal.group);
      const sibling = groupmate ?? terminals.filter((item) => item.project === terminal.project).at(-1);
      if (sibling) active[terminal.project] = sibling.key;
      else delete active[terminal.project];
    }
    set({ terminals, active, paneSizes: withoutSizes(get().paneSizes, terminal.group) });
  },
  activate: (project, key, focus = true) => set({
    active: { ...get().active, [projectKey(project)]: key },
    focusNonce: focus ? get().focusNonce + 1 : 0,
  }),
  opened: (key, id, shell) =>
    set({
      terminals: get().terminals.map((item) => (item.key === key ? { ...item, id, shell, exited: false, exitCode: null } : item)),
    }),
  exited: (key, code = null) =>
    set({ terminals: get().terminals.map((item) => (item.key === key ? { ...item, exited: true, exitCode: code ?? item.exitCode } : item)) }),
  ready: (key) => {
    if (!get().terminals.some((item) => item.key === key && !item.ready)) return;
    set({ terminals: get().terminals.map((item) => (item.key === key ? { ...item, ready: true } : item)) });
  },
  clear: (key) => set({ clearNonce: { ...get().clearNonce, [key]: (get().clearNonce[key] ?? 0) + 1 } }),
  focus: () => set({ focusNonce: get().focusNonce + 1 }),
}));
