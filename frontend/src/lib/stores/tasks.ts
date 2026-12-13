import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import type { ProjectAde, ProjectTask, TaskOutputEvent, TaskStatusEvent } from "../../../../types/workbench";
import { projectKey } from "../paths";
import { closeTerminal, noteTask, projectAde, stopTask, taskLog } from "../workbench-client";
import { useLayout } from "./layout";
import { useTerminals } from "./terminals";

export type TaskRunState = {
  running: boolean;
  exitCode: number | null;
  error: string | null;
  /** Terminal tab that is running this task, when it was opened from the tasks list. */
  terminalKey: string | null;
  returnTerminalKey: string | null;
  /** A background task matched its ready pattern, or a compound task finished its dependencies. */
  ready: boolean;
  /** The user stopped this run. */
  stopped: boolean;
  /** Dependencies this run started. Stopping the run stops them. */
  children: string[];
  /** Run started from this window rather than reported by the backend. */
  local: boolean;
  generation: number;
};

type TasksStore = {
  loaded: Record<string, ProjectAde>;
  runs: Record<string, TaskRunState>;
  logs: Record<string, string[]>;
  selected: Record<string, string>;
  load: (project: string) => Promise<void>;
  /** Runs a task in a terminal. Its `dependsOn` tasks run first. */
  run: (project: string, name: string) => Promise<void>;
  /** Stops a running task, then starts it again. */
  rerun: (project: string, name: string) => Promise<void>;
  stop: (project: string, name: string) => Promise<void>;
  /** Shows the terminal that is running this task. */
  show: (project: string, name: string) => void;
  /** Marks a task stopped when its terminal exits or is closed. */
  terminalEnded: (terminalKey: string, code: number | null, removed: boolean) => void;
  /** Marks a task ready when its terminal output matches the ready pattern. */
  terminalReady: (terminalKey: string) => void;
  select: (project: string, name: string) => Promise<void>;
  appendLogs: (entries: TaskOutputEvent[]) => void;
  applyStatus: (event: TaskStatusEvent) => void;
};

type TaskTerminalRequest = { project: string; task: ProjectTask; runId: number };

const LOG_LIMIT = 400;

let nextGeneration = 1;
const rerunning = new Set<string>();

const emptyAde = (): ProjectAde => ({
  tasks: [],
  tasksError: null,
  tasksWarnings: [],
  tasksFile: false,
  mcp: [],
  mcpError: null,
  mcpFile: false,
  adeDir: false,
  runs: [],
});

function runState(patch: Partial<TaskRunState>): TaskRunState {
  return {
    running: false,
    exitCode: null,
    error: null,
    terminalKey: null,
    returnTerminalKey: null,
    ready: false,
    stopped: false,
    children: [],
    local: false,
    generation: 0,
    ...patch,
  };
}

export function taskRunKey(project: string, name: string) {
  return `${projectKey(project)}\n${name}`;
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

function taskOf(project: string, name: string): ProjectTask | undefined {
  return useTasks.getState().loaded[projectKey(project)]?.tasks.find((item) => item.name === name);
}

function taskForTerminal(terminalKey: string): { project: string; task: ProjectTask | undefined; key: string } | null {
  for (const [key, run] of Object.entries(useTasks.getState().runs)) {
    if (run.terminalKey !== terminalKey) continue;
    const [owner = "", name = ""] = key.split("\n");
    const task = useTasks.getState().loaded[owner]?.tasks.find((item) => item.name === name);
    return { project: owner, task, key };
  }
  return null;
}

function patchRun(key: string, patch: Partial<TaskRunState>) {
  useTasks.setState((state) => {
    const current = state.runs[key];
    if (!current) return state;
    return { runs: { ...state.runs, [key]: { ...current, ...patch } } };
  });
}

function isCurrent(key: string, generation: number) {
  const run = useTasks.getState().runs[key];
  return Boolean(run && run.generation === generation && run.running && !run.stopped);
}

/** Resolves when a task exits cleanly or reports ready. Rejects when it fails or is stopped. */
function waitForTask(project: string, name: string, parentKey: string, parentGeneration: number) {
  const key = taskRunKey(project, name);
  return new Promise<void>((resolve, reject) => {
    const settle = (runs: Record<string, TaskRunState>) => {
      const parent = runs[parentKey];
      if (!parent || parent.generation !== parentGeneration || parent.stopped) {
        reject(new Error("Stopped."));
        return true;
      }
      const run = runs[key];
      if (!run) {
        reject(new Error(`"${name}" did not start.`));
        return true;
      }
      if (run.ready) {
        resolve();
        return true;
      }
      if (run.running) return false;
      if (run.error) reject(new Error(`"${name}" failed: ${run.error}`));
      else if (run.stopped) reject(new Error(`"${name}" was stopped.`));
      else resolve();
      return true;
    };
    if (settle(useTasks.getState().runs)) return;
    const unsubscribe = useTasks.subscribe((state) => {
      if (settle(state.runs)) unsubscribe();
    });
  });
}

/** Resolves once none of `names` is running, with the first failure among them. */
function waitForChildren(project: string, names: string[], parentKey: string, parentGeneration: number) {
  return new Promise<string | null>((resolve) => {
    const settle = (runs: Record<string, TaskRunState>) => {
      const parent = runs[parentKey];
      if (!parent || parent.generation !== parentGeneration || parent.stopped) {
        resolve(null);
        return true;
      }
      const children = names.map((name) => [name, runs[taskRunKey(project, name)]] as const);
      if (children.some(([, run]) => run?.running)) return false;
      const failed = children.find(([, run]) => run?.error);
      resolve(failed ? `"${failed[0]}" failed: ${failed[1]?.error}` : null);
      return true;
    };
    if (settle(useTasks.getState().runs)) return;
    const unsubscribe = useTasks.subscribe((state) => {
      if (settle(state.runs)) unsubscribe();
    });
  });
}

/** Opens the terminal for a task's own command. */
async function launchTerminal(project: string, task: ProjectTask, group: string | undefined, key: string) {
  const owner = projectKey(project);
  const stale = useTerminals.getState().terminals.filter((item) => item.project === owner && item.task === task.name);
  for (const tab of stale) useTerminals.getState().remove(tab.key);
  await noteTask(project, task.name, true);
  if (!useTasks.getState().runs[key]?.running) {
    await noteTask(project, task.name, false);
    return;
  }
  const reveal = task.presentation.reveal === "always" || task.presentation.focus;
  const returnTerminalKey = useTerminals.getState().active[owner] ?? null;
  const terminalKey = useTerminals.getState().add(project, task.cwd || project, {
    title: task.name,
    command: task.command,
    task: task.name,
    group: task.presentation.group || group,
    env: task.env,
    readyPattern: task.readyPattern,
    color: task.color,
    longRunning: task.isBackground,
    background: !reveal,
  });
  if (reveal) revealTerminal(project, terminalKey);
  patchRun(key, { terminalKey, returnTerminalKey, ready: task.isBackground && !task.readyPattern });
}

/** Starts a task and its dependencies. Returns whether this call started it. */
async function startTask(project: string, name: string, group: string | undefined): Promise<boolean> {
  const key = taskRunKey(project, name);
  const current = useTasks.getState().runs[key];
  if (current?.running) return false;
  const task = taskOf(project, name);
  if (!task) throw new Error(`No task named "${name}".`);
  const generation = nextGeneration++;
  useTasks.setState((state) => ({
    runs: { ...state.runs, [key]: runState({ running: true, local: true, generation }) },
  }));
  if (task.dependsOn.length === 0) {
    try {
      await launchTerminal(project, task, group, key);
    } catch (error) {
      patchRun(key, { running: false, error: String(error) });
      throw error;
    }
    return true;
  }
  void runDependencies(project, task, key, generation, group);
  return true;
}

async function runDependencies(project: string, task: ProjectTask, key: string, generation: number, inherited: string | undefined) {
  const sequence = task.dependsOrder === "sequence";
  const childGroup = task.presentation.group || (sequence ? inherited : inherited ?? `compound:${task.name}`);
  const waiting: Promise<void>[] = [];
  try {
    for (const dependency of task.dependsOn) {
      if (!isCurrent(key, generation)) return;
      const started = await startTask(project, dependency, childGroup).catch((caught: unknown) => {
        throw new Error(`Could not start "${dependency}": ${caught instanceof Error ? caught.message : String(caught)}`);
      });
      if (started) {
        const run = useTasks.getState().runs[key];
        if (run) patchRun(key, { children: [...run.children, dependency] });
      }
      const wait = waitForTask(project, dependency, key, generation);
      if (sequence) await wait;
      else waiting.push(wait);
    }
    await Promise.all(waiting);
  } catch (caught) {
    if (isCurrent(key, generation)) {
      const error = caught instanceof Error ? caught.message : String(caught);
      patchRun(key, { running: false, error });
      if (task.presentation.reveal === "silent") revealFailure(project, task.dependsOn);
    }
    return;
  }
  if (!isCurrent(key, generation)) return;
  if (task.command) {
    try {
      await launchTerminal(project, task, childGroup, key);
    } catch (error) {
      if (isCurrent(key, generation)) patchRun(key, { running: false, error: String(error) });
    }
    return;
  }
  patchRun(key, { ready: true });
  const error = await waitForChildren(project, task.dependsOn, key, generation);
  if (isCurrent(key, generation)) patchRun(key, { running: false, error });
}

/** Shows the first failed dependency's terminal. */
function revealFailure(project: string, names: string[]) {
  for (const name of names) {
    const run = useTasks.getState().runs[taskRunKey(project, name)];
    if (run?.error && run.terminalKey) {
      revealTerminal(project, run.terminalKey);
      return;
    }
  }
}

export const useTasks = create<TasksStore>((set, get) => ({
  loaded: {},
  runs: {},
  logs: {},
  selected: {},
  load: async (project) => {
    const ade = await projectAde(project);
    const key = projectKey(project);
    const prefix = `${key}\n`;
    set((state) => {
      const runs = { ...state.runs };
      for (const name of Object.keys(runs)) {
        if (!name.startsWith(prefix) || runs[name]?.terminalKey || runs[name]?.local) continue;
        delete runs[name];
      }
      for (const run of ade.runs) {
        const id = `${prefix}${run.name}`;
        if (runs[id]?.terminalKey || runs[id]?.local) continue;
        runs[id] = runState({ running: run.running, exitCode: run.exitCode, error: run.error });
      }
      return {
        loaded: { ...state.loaded, [key]: { ...ade, tasksWarnings: ade.tasksWarnings ?? [] } },
        runs,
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
    await startTask(project, name, undefined);
    set((state) => ({ selected: { ...state.selected, [projectKey(project)]: name } }));
  },
  rerun: async (project, name) => {
    const key = taskRunKey(project, name);
    if (rerunning.has(key)) return;
    rerunning.add(key);
    try {
      if (get().runs[key]?.running) await get().stop(project, name);
      await get().run(project, name);
    } finally {
      rerunning.delete(key);
    }
  },
  stop: async (project, name) => {
    const key = taskRunKey(project, name);
    const run = get().runs[key];
    if (!run) return;
    if (!run.local && !run.terminalKey) {
      await stopTask(project, name);
      return;
    }
    if (run.running) patchRun(key, { running: false, stopped: true });
    void noteTask(project, name, false).catch(() => undefined);
    for (const child of run.children) await get().stop(project, child);
    if (!run.terminalKey) return;
    const terminal = useTerminals.getState().terminals.find((item) => item.key === run.terminalKey);
    if (!terminal) return;
    if (terminal.id > 0) await closeTerminal(terminal.id);
    else useTerminals.getState().remove(terminal.key);
    useTerminals.getState().exited(terminal.key);
  },
  show: (project, name) => {
    const terminalKey = get().runs[taskRunKey(project, name)]?.terminalKey;
    if (terminalKey && useTerminals.getState().terminals.some((item) => item.key === terminalKey)) revealTerminal(project, terminalKey);
  },
  terminalEnded: (terminalKey, code, removed) => {
    const owner = taskForTerminal(terminalKey);
    set((state) => {
      let changed = false;
      const runs = { ...state.runs };
      for (const [key, run] of Object.entries(runs)) {
        if (run.terminalKey !== terminalKey || !run.running) continue;
        const failed = !removed && code != null && code !== 0;
        runs[key] = { ...run, running: false, exitCode: code, error: failed ? `Exited with code ${code}` : null, stopped: run.stopped || removed };
        const name = key.split("\n")[1];
        if (name && owner?.project) void noteTask(owner.project, name, false).catch(() => undefined);
        changed = true;
      }
      return changed ? { runs } : state;
    });
    if (!owner?.task || removed) return;
    const failed = code != null && code !== 0;
    if (failed && owner.task.presentation.reveal === "silent") revealTerminal(owner.project, terminalKey);
    if (!failed && owner.task.presentation.close) {
      const terminals = useTerminals.getState();
      const wasActive = terminals.active[owner.project] === terminalKey;
      const returnTerminalKey = get().runs[owner.key]?.returnTerminalKey;
      terminals.remove(terminalKey);
      if (wasActive && returnTerminalKey && useTerminals.getState().terminals.some((item) => item.key === returnTerminalKey)) {
        useTerminals.getState().activate(owner.project, returnTerminalKey);
      }
      return;
    }
  },
  terminalReady: (terminalKey) => {
    set((state) => {
      let changed = false;
      const runs = { ...state.runs };
      for (const [key, run] of Object.entries(runs)) {
        if (run.terminalKey !== terminalKey || run.ready) continue;
        runs[key] = { ...run, ready: true };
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
  appendLogs: (entries) => {
    if (entries.length === 0) return;
    // The terminal paints live output. Keep the capped line buffer without a React update.
    const logs = get().logs;
    for (const entry of entries) {
      const key = taskRunKey(entry.project, entry.name);
      const current = logs[key] ?? [];
      current.push(entry.line);
      if (current.length > LOG_LIMIT) current.splice(0, current.length - LOG_LIMIT);
      logs[key] = current;
    }
  },
  applyStatus: (event) => {
    const key = taskRunKey(event.project, event.name);
    set((state) => {
      const current = state.runs[key];
      if (current?.local && current.running) return state;
      return {
        runs: {
          ...state.runs,
          [key]: runState({
            running: event.running,
            exitCode: event.exitCode,
            error: event.error,
            terminalKey: current?.terminalKey ?? null,
            returnTerminalKey: current?.returnTerminalKey ?? null,
          }),
        },
      };
    });
  },
}));

function revealTerminal(project: string, terminalKey: string) {
  const layout = useLayout.getState();
  if (!layout.bottomOpen || layout.bottomTab !== "terminal" || layout.bottomCollapsed || layout.zen) {
    layout.update({ bottomOpen: true, bottomTab: "terminal", bottomCollapsed: false, zen: false });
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
      if (!next) useTasks.getState().terminalEnded(terminal.key, null, true);
      else if (next.exited && !terminal.exited) useTasks.getState().terminalEnded(terminal.key, next.exitCode, false);
      else if (next.ready && !terminal.ready) useTasks.getState().terminalReady(terminal.key);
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
  const unlistenRequest = listen<TaskTerminalRequest>("task-terminal-request", (event) => {
    const { project, task, runId } = event.payload;
    const owner = projectKey(project);
    const existing = useTerminals.getState().terminals.filter((item) => item.project === owner && item.task === task.name);
    if (existing.some((item) => item.taskRunId === runId)) return;
    for (const tab of existing) useTerminals.getState().remove(tab.key);
    const returnTerminalKey = useTerminals.getState().active[owner] ?? null;
    const terminalKey = useTerminals.getState().add(project, task.cwd || project, {
      title: task.name,
      command: task.command,
      task: task.name,
      taskRunId: runId,
      group: task.presentation.group,
      env: task.env,
      readyPattern: task.readyPattern,
      color: task.color,
      longRunning: task.isBackground,
    });
    const key = taskRunKey(project, task.name);
    useTasks.setState((state) => ({
      runs: { ...state.runs, [key]: runState({ ...state.runs[key], running: true, terminalKey, returnTerminalKey, generation: runId }) },
    }));
    revealTerminal(project, terminalKey);
  });
  return () => {
    pumped = false;
    if (frame) window.cancelAnimationFrame(frame);
    void unlistenOutput.then((unlisten) => unlisten());
    void unlistenStatus.then((unlisten) => unlisten());
    void unlistenRequest.then((unlisten) => unlisten());
  };
}
