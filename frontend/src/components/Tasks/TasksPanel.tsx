import { FilePen, Pin, Play, RefreshCw, Square } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { ProjectTask } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { useEditor } from "../../lib/stores/editor";
import { taskRunKey, useTasks, type TaskRunState } from "../../lib/stores/tasks";
import { useTerminals } from "../../lib/stores/terminals";
import { messageOf } from "../../lib/tree";
import { projectKey } from "../../lib/paths";
import { writeTextFile } from "../../lib/workbench-client";

const TASKS_TEMPLATE = `# Each task is a name, a shell command, and a color.
# Set statusBar: true to keep that task on the status bar.
# These tasks are exposed to the agent as the tasks MCP.

"Dev":
  command: "pnpm dev"
  color: "#cef413"
  statusBar: true
`;

const NO_TASKS: ProjectTask[] = [];
const NO_PINS: string[] = [];

type Props = {
  project: string;
};

function taskSlugs(names: string[]) {
  const used = new Set<string>();
  return names.map((name) => {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "task";
    let slug = base;
    let index = 2;
    while (used.has(slug)) {
      slug = `${base}-${index}`;
      index += 1;
    }
    used.add(slug);
    return slug;
  });
}

const TASK_TOOLS = ["list_tasks", "run_task", "stop_task", "task_status", "task_log"];

function TasksMcp({ tasks, tasksError, tasksFile }: { tasks: ProjectTask[]; tasksError: string | null; tasksFile: boolean }) {
  const exposed = tasksFile && !tasksError && tasks.length > 0;
  return (
    <section id="tasks-mcp" className="shrink-0 border-b border-zinc-800/80 px-3 pb-2">
      <div id="tasks-mcp-header" className="flex h-6 items-center gap-2">
        <span id="tasks-mcp-title" className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
          MCP
        </span>
        <span id="tasks-mcp-name" className="min-w-0 flex-1 truncate text-xs text-zinc-300">
          tasks
        </span>
        <span id="tasks-mcp-state" className={cn("shrink-0 text-[10px] tracking-wide uppercase", exposed ? "text-zinc-300" : "text-zinc-600")}>
          {exposed ? "exposed" : "off"}
        </span>
      </div>
      <p id="tasks-mcp-copy" className="text-xs text-zinc-500">
        {exposed
          ? "Generated from .ce-ade/tasks.yml. A new agent session can run and monitor these tasks."
          : tasksError
            ? "Fix .ce-ade/tasks.yml to expose the tasks MCP."
            : "Add a task to expose an MCP the agent can use to run and monitor them."}
      </p>
      {exposed ? (
        <div id="tasks-mcp-tools" className="mt-1 flex flex-wrap gap-1">
          {TASK_TOOLS.map((tool) => (
            <span id={`tasks-mcp-tool-${tool}`} key={tool} className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
              {tool}
            </span>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function HeaderButton({ id, label, onClick, children }: { id: string; label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button id={id} type="button" title={label} aria-label={label} onClick={onClick} className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">
      {children}
    </button>
  );
}

export function TasksPanel({ project }: Props) {
  const key = projectKey(project);
  const ade = useTasks((state) => state.loaded[key]);
  const pins = useTasks((state) => state.pins[key]) ?? NO_PINS;
  const runs = useTasks((state) => state.runs);
  const activeTerminal = useTerminals((state) => state.active[key]);
  const [error, setError] = useState<string | null>(null);
  const tasks = ade?.tasks ?? NO_TASKS;
  const slugs = useMemo(() => taskSlugs(tasks.map((task) => task.name)), [tasks]);

  const reload = () => {
    setError(null);
    void useTasks.getState().load(project).catch((caught) => setError(messageOf(caught)));
  };

  const openAdeFile = async (path: string, text: string, exists: boolean) => {
    setError(null);
    try {
      if (!exists) {
        await writeTextFile({ project, path, text, encoding: "utf-8", eol: "lf", expectedMtimeMs: null });
        await useTasks.getState().load(project);
      }
      useEditor.getState().openFile(path);
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const runOrStop = (name: string, run: TaskRunState | undefined) => {
    setError(null);
    const action = run?.running ? useTasks.getState().stop(project, name) : useTasks.getState().run(project, name);
    void action.catch((caught) => setError(messageOf(caught)));
  };

  if (!ade) {
    return (
      <div id="tasks-panel" className="flex min-h-0 flex-1 flex-col">
        <div id="tasks-header" className="flex h-8 shrink-0 items-center px-3">
          <span id="tasks-title" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
            Tasks
          </span>
        </div>
        <p id="tasks-loading" className="px-3 py-2 text-xs text-zinc-500">
          Reading .ce-ade…
        </p>
      </div>
    );
  }

  if (!ade.adeDir) {
    return (
      <div id="tasks-panel" className="flex min-h-0 flex-1 flex-col">
        <div id="tasks-header" className="flex h-8 shrink-0 items-center gap-1 px-3">
          <span id="tasks-title" className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
            Tasks
          </span>
          <HeaderButton id="tasks-refresh" label="Refresh tasks" onClick={reload}>
            <RefreshCw id="tasks-refresh-icon" size={13} />
          </HeaderButton>
        </div>
        {error ? (
          <p id="tasks-error" className="shrink-0 px-3 pb-2 text-xs text-red-300">
            {error}
          </p>
        ) : null}
        <div id="tasks-missing" className="flex flex-1 flex-col gap-2 px-3 py-3">
          <p id="tasks-missing-copy" className="text-xs text-zinc-500">
            No .ce-ade. Generate a tasks file for you?
          </p>
          <button
            id="tasks-create"
            type="button"
            onClick={() => void openAdeFile(".ce-ade/tasks.yml", TASKS_TEMPLATE, false)}
            className="self-start rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
          >
            Generate tasks.yml
          </button>
        </div>
      </div>
    );
  }

  return (
    <div id="tasks-panel" className="flex min-h-0 flex-1 flex-col">
      <div id="tasks-header" className="flex h-8 shrink-0 items-center gap-1 px-3">
        <span id="tasks-title" className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          Tasks
        </span>
        <HeaderButton id="tasks-edit" label="Edit .ce-ade/tasks.yml" onClick={() => void openAdeFile(".ce-ade/tasks.yml", TASKS_TEMPLATE, Boolean(ade?.tasksFile))}>
          <FilePen id="tasks-edit-icon" size={14} />
        </HeaderButton>
        <HeaderButton id="tasks-refresh" label="Refresh tasks" onClick={reload}>
          <RefreshCw id="tasks-refresh-icon" size={13} />
        </HeaderButton>
      </div>
      {error ? (
        <p id="tasks-error" className="shrink-0 px-3 pb-2 text-xs text-red-300">
          {error}
        </p>
      ) : null}
      {ade?.tasksError ? (
        <p id="tasks-file-error" className="shrink-0 px-3 pb-2 text-xs text-amber-300">
          {ade.tasksError}
        </p>
      ) : null}

      <TasksMcp tasks={tasks} tasksError={ade?.tasksError ?? null} tasksFile={Boolean(ade?.tasksFile)} />

      {!ade?.tasksFile && !ade?.tasksError ? (
        <div id="tasks-empty" className="flex flex-1 flex-col gap-2 px-3 py-3">
          <p id="tasks-empty-copy" className="text-xs text-zinc-500">
            This project has no .ce-ade/tasks.yml yet. Add a name, a command, and a color for each task.
          </p>
          <button
            id="tasks-create"
            type="button"
            onClick={() => void openAdeFile(".ce-ade/tasks.yml", TASKS_TEMPLATE, false)}
            className="self-start rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
          >
            Create tasks.yml
          </button>
        </div>
      ) : (
          <div id="tasks-list" className="min-h-0 flex-1 overflow-y-auto py-1">
            {tasks.length === 0 && ade?.tasksFile ? (
              <p id="tasks-none" className="px-3 py-2 text-xs text-zinc-500">
                No tasks in .ce-ade/tasks.yml.
              </p>
            ) : null}
            {tasks.map((task, index) => {
              const slug = slugs[index];
              const run = runs[taskRunKey(project, task.name)];
              const running = Boolean(run?.running);
              const filePinned = task.statusBar;
              const pinned = filePinned || pins.includes(task.name);
              const active = Boolean(run?.terminalKey) && run?.terminalKey === activeTerminal;
              return (
                <div
                  id={`task-row-${slug}`}
                  key={task.name}
                  title={task.command}
                  onClick={() => useTasks.getState().show(project, task.name)}
                  className={cn("flex w-full cursor-pointer items-center gap-2 px-3 py-0.5 text-left text-xs", active ? "bg-zinc-900 text-zinc-100" : "text-zinc-300 hover:bg-zinc-900/70")}
                >
                  <span id={`task-color-${slug}`} className={cn("size-2 shrink-0 rounded-full", running && "agent-pulse")} style={{ backgroundColor: task.color }} />
                  <span id={`task-name-${slug}`} className="min-w-0 flex-1 truncate">
                    {task.name}
                  </span>
                  {run && !running && run.exitCode != null && run.exitCode !== 0 ? (
                    <span id={`task-exit-${slug}`} className="shrink-0 text-[10px] text-red-400 tabular-nums">
                      {run.exitCode}
                    </span>
                  ) : null}
                  {filePinned ? (
                    <span id={`task-file-pin-${slug}`} title="Shown on the status bar from tasks.yml" className="flex size-5 items-center justify-center text-zinc-300">
                      <Pin id={`task-file-pin-icon-${slug}`} size={12} />
                    </span>
                  ) : (
                    <button
                      id={`task-pin-${slug}`}
                      type="button"
                      title={pinned ? "Hide from the status bar" : "Show on the status bar"}
                      aria-label={pinned ? `Hide ${task.name} from the status bar` : `Show ${task.name} on the status bar`}
                      aria-pressed={pinned}
                      onClick={(event) => {
                        event.stopPropagation();
                        useTasks.getState().togglePin(project, task.name);
                      }}
                      className={cn("flex size-5 items-center justify-center rounded hover:bg-zinc-800", pinned ? "text-zinc-200" : "text-zinc-600 hover:text-zinc-300")}
                    >
                      <Pin id={`task-pin-icon-${slug}`} size={12} />
                    </button>
                  )}
                  <button
                    id={`task-run-${slug}`}
                    type="button"
                    title={running ? "Stop" : "Run in terminal"}
                    aria-label={running ? `Stop ${task.name}` : `Run ${task.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      runOrStop(task.name, run);
                    }}
                    className="flex size-5 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    {running ? <Square id={`task-stop-icon-${slug}`} size={11} /> : <Play id={`task-play-icon-${slug}`} size={12} />}
                  </button>
                </div>
              );
            })}
          </div>
      )}
    </div>
  );
}
