import { coalesceRefresh } from "../runtime/task-config";
import { dismissTaskTerminal, type TaskDismiss } from "../task-dismiss";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { create } from "zustand";
import type { ProjectAde, TaskOrigin, TaskPhase, ProjectTask, TaskStatusEvent, TaskTerminalRequest } from "../../../../types/workbench";
import { projectKey, projectOwner } from "../paths";
import { projectAde, runTask, stopTask, taskLog } from "../workbench-client";
import { toolIsShowing, useLayout } from "./layout";
import { useTerminals } from "./terminals";

export type TaskRunState = {
  running: boolean;
  exitCode: number | null;
  error: string | null;
  /** Terminal tab that is running this task, when it was opened from the tasks list. */
  terminalKey: string | null;
  terminalId: number | null;
  returnTerminalKey: string | null;
  /** A background task matched its ready pattern, or a compound task finished its dependencies. */
  ready: boolean;
  /** The user stopped this run. */
  stopped: boolean;
  state: TaskPhase;
  generation: number;
  urls: string[];
  startedAtMs: number | null;
};

type TasksStore = {
  loaded: Record<string, ProjectAde>;
  runs: Record<string, TaskRunState>;
  logs: Record<string, string[]>;
  selected: Record<string, string>;
  load: (project: string) => Promise<void>;
  /** Runs a task in a terminal. Its `dependsOn` tasks run first. */
  run: (project: string, name: string) => Promise<void>;
  /** Replaces a running task. */
  rerun: (project: string, name: string) => Promise<void>;
  stop: (project: string, name: string) => Promise<void>;
  /** Shows the terminal that is running this task. */
  show: (project: string, name: string) => void;
  /** Marks a task stopped when its terminal exits or is closed. */
  terminalEnded: (terminalKey: string, code: number | null, removed: boolean) => void;
  select: (project: string, name: string) => Promise<void>;
  applyStatus: (event: TaskStatusEvent) => void;
};

const rerunning = new Set<string>();

const emptyAde = (): ProjectAde => ({
  tasks: [],
  tasksError: null,
  tasksWarnings: [],
  tasksFile: false,
  taskConfigFile: null,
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
    terminalId: null,
    returnTerminalKey: null,
    ready: false,
    stopped: false,
    state: "idle",
    generation: 0,
    urls: [],
    startedAtMs: null,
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

const refreshTasks = coalesceRefresh();

export const useTasks = create<TasksStore>((set, get) => ({
  loaded: {},
  runs: {},
  logs: {},
  selected: {},
  load: (project) => refreshTasks(projectKey(project), async () => {
    const previousRuns = get().runs;
    const ade = await projectAde(project);
    const key = projectKey(project);
    const prefix = `${key}\n`;
    set((state) => {
      const runs = { ...state.runs };
      const reported = new Set(ade.runs.map(run => prefix + run.name));
      for (const name of Object.keys(runs)) {
        if (previousRuns[name] !== state.runs[name] || !name.startsWith(prefix) || reported.has(name)) continue;
        delete runs[name];
      }
      for (const run of ade.runs) {
        const id = `${prefix}${run.name}`;
        const current = runs[id];
        if (previousRuns[id] !== state.runs[id] || (current?.generation ?? 0) > run.runId) continue;
        const same = current?.generation === run.runId;
        if (same && !current.running && run.running) continue;
        const tab = useTerminals.getState().terminals.find(item =>
          item.project === key && item.task === run.name && item.taskRunId === run.runId);
        runs[id] = runState({ ...(same ? current : {}), terminalKey: tab?.key ?? null,
          state: run.state, terminalId: run.terminalId, generation: run.runId, ready: run.ready, stopped: run.stopped,
          running: run.running, exitCode: run.exitCode, error: run.error, urls: run.urls ?? [], startedAtMs: run.startedAtMs ?? null });
      }
      return {
        loaded: { ...state.loaded, [key]: { ...ade, tasksWarnings: ade.tasksWarnings ?? [] } },
        runs,
      };
    });
  }),
  run: async (project, name) => {
    const key = taskRunKey(project, name);
    const current = get().runs[key];
    if (rerunning.has(key) || current?.state === "stopping" || current?.state === "restarting") return;
    rerunning.add(key);
    try {
      set((state) => ({ selected: { ...state.selected, [projectKey(project)]: name } }));
      await runTask(project, name, current?.running ? current.generation : undefined);
    } finally {
      rerunning.delete(key);
    }
  },
  rerun: (project, name) => get().run(project, name),
  stop: (project, name) => stopTask(project, name),
  show: (project, name) => {
    const seen = new Set<string>();
    const find = (item: string): string | undefined => {
      if (seen.has(item)) return;
      seen.add(item);
      const run = get().runs[taskRunKey(project, item)];
      const deps = [...(taskOf(project, item)?.dependsOn ?? [])];
      const failed = (dep: string) => Boolean(get().runs[taskRunKey(project, dep)]?.error);
      deps.sort((a, b) => Number(failed(b)) - Number(failed(a)));
      if (deps[0] && failed(deps[0])) {
        const key = find(deps[0]);
        if (key) return key;
      }
      if (run?.terminalKey && useTerminals.getState().terminals.some(t => t.key === run.terminalKey)) return run.terminalKey;
      for (const dep of deps) {
        const key = find(dep);
        if (key) return key;
      }
    };
    const key = find(name);
    if (!key) return;
    useTerminals.getState().activate(project, key);
    useLayout.getState().showTool("terminal");
  },
  terminalEnded: (terminalKey, code, removed) => {
    const owner = taskForTerminal(terminalKey);
    if (!owner?.task || removed) return;
    const run = get().runs[owner.key];
    if (!run || run.stopped || run.running) return;
    const failed = Boolean(run.error) || (code != null && code !== 0);
    if (failed && owner.task.presentation.reveal === "silent") selectIfVisible(owner.project, terminalKey, false);
    if (!failed && run.state === "completed" && owner.task.presentation.close) {
      const terminals = useTerminals.getState();
      const wasActive = terminals.active[owner.project] === terminalKey;
      const returnTerminalKey = get().runs[owner.key]?.returnTerminalKey;
      terminals.remove(terminalKey);
      if (wasActive && returnTerminalKey && useTerminals.getState().terminals.some((item) => item.key === returnTerminalKey)) {
        useTerminals.getState().activate(owner.project, returnTerminalKey, false);
      }
      return;
    }
  },
  select: async (project, name) => {
    const key = taskRunKey(project, name);
    const run = get().runs[key];
    const previousLog = get().logs[key];
    set((state) => ({ selected: { ...state.selected, [projectKey(project)]: name } }));
    try {
      const lines = await taskLog(project, name);
      set((state) => {
        const current = state.runs[key];
        if (current?.generation !== run?.generation ||
            state.logs[key] !== previousLog) return state;
        return { logs: { ...state.logs, [key]: lines } };
      });
    } catch {
      // The live log is still shown.
    }
  },
  applyStatus: (event) => {
    if (event.projectId && event.projectId !== projectOwner(event.project)) return;
    const key = taskRunKey(event.project, event.name);
    set((state) => {
      const current = state.runs[key];
      if (current && current.generation > event.runId) return state;
      const same = current?.generation === event.runId;
      if (same && !current.running && event.running) return state;
      return {
        logs: same ? state.logs : { ...state.logs, [key]: [] },
        runs: {
          ...state.runs,
          [key]: runState({
            ...current,
            state: event.state,
            terminalId: event.terminalId,
            stopped: event.stopped,
            generation: event.runId,
            ready: event.ready ?? false,
            running: event.running,
            exitCode: event.exitCode,
            error: event.error,
            urls: event.urls ?? current?.urls ?? [],
            startedAtMs: event.startedAtMs ?? current?.startedAtMs ?? null,
          }),
        },
      };
    });
  },
}));

// Task presentation can select a tab, but only an explicit Show action opens the panel.
function selectIfVisible(project: string, terminalKey: string, focus: boolean) {
  const layout = useLayout.getState();
  const bottom = layout.bottomOpen && !layout.bottomCollapsed && layout.bottomTab === "terminal";
  if (layout.zen || !(bottom || toolIsShowing(layout.left, "terminal") || toolIsShowing(layout.right, "terminal"))) return;
  // Switching panes would hide the user's input even without calling focus().
  if (!focus && document.getElementById("bottom-panel")?.contains(document.activeElement)) return;
  useTerminals.getState().activate(project, terminalKey, focus);
}

let watchingTerminals = false;

function watchTaskTerminals() {
  if (watchingTerminals) return;
  watchingTerminals = true;
  useTerminals.subscribe((state, previous) => {
    if (state.terminals === previous.terminals) return;
    const byKey = new Map(state.terminals.map(tab => [tab.key, tab]));
    for (const terminal of previous.terminals) {
      if (!terminal.task) continue;
      const next = byKey.get(terminal.key);
      if (!next) useTasks.getState().terminalEnded(terminal.key, null, true);
      else if (next.exited && !terminal.exited) useTasks.getState().terminalEnded(terminal.key, next.exitCode, false);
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
  // Each run's terminal belongs to one window. Without a target, listen also receives events sent to other windows.
  const here = { target: getCurrentWindow().label };
  const unlistenDismiss = listen<TaskDismiss>("task-dismiss", ({ payload }) => {
    const closed = dismissTaskTerminal(useTerminals.getState, { ...payload, project: projectKey(payload.project) });
    void emit(payload.reply, closed);
  }, here);
  const unlistenStatus = listen<TaskStatusEvent>("task-status", (event) => {
    useTasks.getState().applyStatus(event.payload);
  });
  const unlistenReveal = listen<[string, string, TaskOrigin]>("task-reveal", ({ payload: [project, name, origin] }) => {
    const owner = projectKey(project);
    const tab = useTerminals.getState().terminals.find((item) => item.project === owner && item.task === name && !item.exited);
    if (tab) selectIfVisible(project, tab.key, origin === "user");
  });
  const unlistenRequest = listen<TaskTerminalRequest>("task-terminal-request", (event) => {
    const { project, task, runId, origin } = event.payload;
    const key = taskRunKey(project, task.name);
    const current = useTasks.getState().runs[key];
    if (current && (current.generation > runId ||
        (current.generation === runId && (!current.running || current.terminalId != null)))) return;
    const owner = projectKey(project);
    const existing = useTerminals.getState().terminals.filter((item) => item.project === owner && item.task === task.name);
    if (existing.some((item) => item.taskRunId === runId) || (current?.generation === runId && (current.state === "stopping" || current.state === "restarting"))) return;
    const returnTerminalKey = useTerminals.getState().active[owner] ?? null;
    const terminalKey = useTerminals.getState().add(project, task.cwd || project, {
      title: task.name,
      command: task.command,
      task: task.name,
      taskRunId: runId,
      group: task.presentation.group,
      clear: task.presentation.clear,
      env: task.env,
      readyPattern: task.readyPattern,
      color: task.color,
      longRunning: task.isBackground,
      background: true,
    });
    if (task.presentation.focus && !existing.some(item => item.group === useTerminals.getState().terminals.find(t => t.key === returnTerminalKey)?.group)) {
      selectIfVisible(project, terminalKey, origin === "user");
    }
    useTasks.setState((state) => ({
      logs: { ...state.logs, [key]: [] },
      runs: { ...state.runs, [key]: runState({ ...(current?.generation === runId ? current : { state: "starting" as const }), running: true, terminalKey, returnTerminalKey, generation: runId }) },
    }));
  }, here);
  return () => {
    pumped = false;
    void unlistenDismiss.then((unlisten) => unlisten());
    void unlistenStatus.then((unlisten) => unlisten());
    void unlistenReveal.then((unlisten) => unlisten());
    void unlistenRequest.then((unlisten) => unlisten());
  };
}
