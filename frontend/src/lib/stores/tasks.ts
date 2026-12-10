import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import type { ProjectAde, TaskOutputEvent, TaskStatusEvent } from "../../../../types/workbench";
import { projectKey } from "../paths";
import { closeTerminal, projectAde, stopTask, taskLog } from "../workbench-client";
import { readState, writeState } from "../workspace-state";
import { useLayout } from "./layout";
import { useTerminals } from "./terminals";

export type TaskRunState = {
  running: boolean;
  exitCode: number | null;
  error: string | null;
  /** Terminal tab that is running this task, when it was opened from the tasks list. */
  terminalKey: string | null;
};

type TasksStore = {
  loaded: Record<string, ProjectAde>;
  runs: Record<string, TaskRunState>;
  logs: Record<string, string[]>;
  selected: Record<string, string>;
  pins: Record<string, string[]>;
  load: (project: string) => Promise<void>;
  run: (project: string, name: string) => Promise<void>;
  stop: (project: string, name: string) => Promise<void>;
  /** Shows the terminal that is running this task. */
  show: (project: string, name: string) => void;
  /** Marks a task stopped when its terminal exits or is closed. */
  terminalEnded: (terminalKey: string) => void;
  select: (project: string, name: string) => Promise<void>;
  togglePin: (project: string, name: string) => void;
  appendLogs: (entries: TaskOutputEvent[]) => void;
  applyStatus: (event: TaskStatusEvent) => void;
};

const LOG_LIMIT = 400;

const emptyAde = (): ProjectAde => ({
  tasks: [],
  tasksError: null,
  tasksFile: false,
  mcp: [],
  mcpError: null,
  mcpFile: false,
  adeDir: false,
  runs: [],
});

export function taskRunKey(project: string, name: string) {
  return `${projectKey(project)}\n${name}`;
}

function pinStorageKey(project: string) {
  return `task-pins:${projectKey(project)}`;
}

function readPins(project: string) {
  const value = readState<unknown>(pinStorageKey(project), []);
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

export function useRunningTaskCount(project: string | null) {
  return useTasks((state) => {
    if (!project) return 0;
    const prefix = `${projectKey(project)}\n`;
    return Object.entries(state.runs).filter(([key, run]) => key.startsWith(prefix) && run.running).length;
  });
}

/** Tasks defined for the active project in `.ce-ade/tasks.yml`. */
export function useTaskCount(project: string | null) {
  return useTasks((state) => {
    if (!project) return 0;
    return state.loaded[projectKey(project)]?.tasks.length ?? 0;
  });
}

export const useTasks = create<TasksStore>((set, get) => ({
  loaded: {},
  runs: {},
  logs: {},
  selected: {},
  pins: {},
  load: async (project) => {
    const ade = await projectAde(project);
    const key = projectKey(project);
    const prefix = `${key}\n`;
    set((state) => {
      const runs = { ...state.runs };
      for (const name of Object.keys(runs)) {
        if (!name.startsWith(prefix) || runs[name]?.terminalKey) continue;
        delete runs[name];
      }
      for (const run of ade.runs) {
        const id = `${prefix}${run.name}`;
        if (runs[id]?.terminalKey) continue;
        runs[id] = { running: run.running, exitCode: run.exitCode, error: run.error, terminalKey: null };
      }
      return {
        loaded: { ...state.loaded, [key]: ade },
        runs,
        pins: { ...state.pins, [key]: state.pins[key] ?? readPins(project) },
      };
    });
  },
  run: async (project, name) => {
    const key = taskRunKey(project, name);
    const current = get().runs[key];
    if (current?.running) {
      if (current.terminalKey) revealTerminal(project, current.terminalKey);
      return;
    }
    const owner = projectKey(project);
    const task = get().loaded[owner]?.tasks.find((item) => item.name === name);
    if (!task) throw new Error(`No task named "${name}".`);
    const stale = useTerminals.getState().terminals.filter((item) => item.project === owner && item.task === name);
    for (const tab of stale) useTerminals.getState().remove(tab.key);
    const terminalKey = useTerminals.getState().add(project, project, { title: name, command: task.command, task: name });
    revealTerminal(project, terminalKey);
    set((state) => ({
      runs: { ...state.runs, [key]: { running: true, exitCode: null, error: null, terminalKey } },
      selected: { ...state.selected, [owner]: name },
    }));
  },
  stop: async (project, name) => {
    const key = taskRunKey(project, name);
    const run = get().runs[key];
    if (!run?.terminalKey) {
      await stopTask(project, name);
      return;
    }
    const terminal = useTerminals.getState().terminals.find((item) => item.key === run.terminalKey);
    if (!terminal) {
      get().terminalEnded(run.terminalKey);
      return;
    }
    if (terminal.id > 0) await closeTerminal(terminal.id);
    else useTerminals.getState().remove(terminal.key);
    useTerminals.getState().exited(terminal.key);
    get().terminalEnded(terminal.key);
  },
  show: (project, name) => {
    const terminalKey = get().runs[taskRunKey(project, name)]?.terminalKey;
    if (terminalKey && useTerminals.getState().terminals.some((item) => item.key === terminalKey)) revealTerminal(project, terminalKey);
  },
  terminalEnded: (terminalKey) => {
    set((state) => {
      let changed = false;
      const runs = { ...state.runs };
      for (const [key, run] of Object.entries(runs)) {
        if (run.terminalKey !== terminalKey || !run.running) continue;
        runs[key] = { ...run, running: false };
        changed = true;
      }
      return changed ? { runs } : state;
    });
  },
  select: async (project, name) => {
    const key = taskRunKey(project, name);
    set((state) => ({ selected: { ...state.selected, [projectKey(project)]: name } }));
    try {
      const lines = await taskLog(project, name);
      set((state) => {
        const current = state.logs[key];
        if (current && current.length >= lines.length) return state;
        return { logs: { ...state.logs, [key]: lines } };
      });
    } catch {
      // The live log is still shown.
    }
  },
  togglePin: (project, name) => {
    const key = projectKey(project);
    const current = get().pins[key] ?? readPins(project);
    const pins = current.includes(name) ? current.filter((item) => item !== name) : [...current, name];
    writeState(pinStorageKey(project), pins);
    set((state) => ({ pins: { ...state.pins, [key]: pins } }));
  },
  appendLogs: (entries) => {
    if (entries.length === 0) return;
    set((state) => {
      const logs = { ...state.logs };
      for (const entry of entries) {
        const key = taskRunKey(entry.project, entry.name);
        const next = [...(logs[key] ?? []), entry.line];
        logs[key] = next.length > LOG_LIMIT ? next.slice(next.length - LOG_LIMIT) : next;
      }
      return { logs };
    });
  },
  applyStatus: (event) => {
    const key = taskRunKey(event.project, event.name);
    set((state) => ({
      runs: {
        ...state.runs,
        [key]: { running: event.running, exitCode: event.exitCode, error: event.error, terminalKey: state.runs[key]?.terminalKey ?? null },
      },
    }));
  },
}));

function revealTerminal(project: string, terminalKey: string) {
  const layout = useLayout.getState();
  if (!layout.bottomOpen || layout.bottomTab !== "terminal" || layout.zen) {
    layout.update({ bottomOpen: true, bottomTab: "terminal", zen: false });
  }
  useTerminals.getState().activate(project, terminalKey);
}

let watchingTerminals = false;

function watchTaskTerminals() {
  if (watchingTerminals) return;
  watchingTerminals = true;
  useTerminals.subscribe((state, previous) => {
    for (const terminal of previous.terminals) {
      if (!terminal.task) continue;
      const next = state.terminals.find((item) => item.key === terminal.key);
      if (!next || (next.exited && !terminal.exited)) useTasks.getState().terminalEnded(terminal.key);
    }
  });
}

watchTaskTerminals();

export function adeOf(project: string | null): ProjectAde {
  if (!project) return emptyAde();
  return useTasks.getState().loaded[projectKey(project)] ?? emptyAde();
}

let pumped = false;

/** Subscribes to task output for the life of the workbench. */
export function startTaskPump() {
  if (pumped) return () => undefined;
  pumped = true;
  let lines: TaskOutputEvent[] = [];
  let frame = 0;
  const flush = () => {
    frame = 0;
    const batch = lines;
    lines = [];
    useTasks.getState().appendLogs(batch);
  };
  const unlistenOutput = listen<TaskOutputEvent>("task-output", (event) => {
    lines.push(event.payload);
    if (!frame) frame = window.requestAnimationFrame(flush);
  });
  const unlistenStatus = listen<TaskStatusEvent>("task-status", (event) => {
    useTasks.getState().applyStatus(event.payload);
  });
  return () => {
    pumped = false;
    if (frame) window.cancelAnimationFrame(frame);
    void unlistenOutput.then((unlisten) => unlisten());
    void unlistenStatus.then((unlisten) => unlisten());
  };
}
