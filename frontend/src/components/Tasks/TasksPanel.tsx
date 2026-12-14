import { ChevronDown, ChevronRight, FilePen, Play, RefreshCw, Square } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { FileStat, ProjectMcp, ProjectTask } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { useEditor } from "../../lib/stores/editor";
import { taskRunKey, useTasks, type TaskRunState } from "../../lib/stores/tasks";
import { useTerminals } from "../../lib/stores/terminals";
import { messageOf } from "../../lib/tree";
import { projectKey } from "../../lib/paths";
import { statPath, writeTextFile } from "../../lib/workbench-client";

const TASKS_TEMPLATE = `# Each task is a name, a shell command, and a color.
# Keys follow VS Code tasks.json: dependsOn, dependsOrder, group, detail, hide,
# isBackground, readyPattern, mcpServer, options (cwd, env), and presentation (group, reveal, close).
# Tasks with the same presentation.group open side by side in one split terminal.
# Set showInStatusBar: false to keep a task off the status bar.
# These tasks are exposed to the agent as the tasks MCP.

"Dev":
  command: "pnpm dev"
  color: "#cef413"
  group: build
`;

const NO_TASKS: ProjectTask[] = [];
const TASKS_REFRESH_MS = 10_000;
const TASKS_WATCH_PATHS = [".ce-ade", ".ce-ade/tasks.yml", ".ce-ade/tasks.yaml", ".ce-ade/mcp.json"] as const;
const MISSING_STAT: FileStat = { exists: false, folder: false, mtimeMs: 0, size: 0 };

function stampOf(stat: FileStat) {
  return `${stat.exists ? 1 : 0}:${stat.folder ? 1 : 0}:${stat.mtimeMs}:${stat.size}`;
}

async function tasksStamp(project: string) {
  const stats = await Promise.all(TASKS_WATCH_PATHS.map((path) => statPath(project, path).catch(() => MISSING_STAT)));
  return stats.map(stampOf).join("|");
}

type Props = {
  project: string;
  /** False while another tool on this side is showing. */
  visible?: boolean;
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

function slugOf(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "task";
}

type TaskSection = {
  /** Group kind, or empty for ungrouped tasks. */
  kind: string;
  tasks: ProjectTask[];
};

const KIND_ORDER = ["build", "test"];

/** Visible tasks by group kind: build, test, other kinds by name, then ungrouped. File order within each. */
function taskSections(tasks: ProjectTask[]): TaskSection[] {
  const byKind = new Map<string, ProjectTask[]>();
  for (const task of tasks) {
    if (task.hide) continue;
    const list = byKind.get(task.group) ?? [];
    list.push(task);
    byKind.set(task.group, list);
  }
  const rank = (kind: string) => {
    if (!kind) return KIND_ORDER.length + 1;
    const index = KIND_ORDER.indexOf(kind);
    return index >= 0 ? index : KIND_ORDER.length;
  };
  return [...byKind.entries()]
    .sort(([left], [right]) => rank(left) - rank(right) || left.localeCompare(right))
    .map(([kind, list]) => ({ kind, tasks: list }));
}

function sectionTitle(kind: string) {
  if (!kind) return "Other";
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function runFailure(run: TaskRunState | undefined) {
  if (!run || run.running || run.stopped) return null;
  if (run.exitCode != null && run.exitCode !== 0) return String(run.exitCode);
  return run.error ? "!" : null;
}

type TaskRowProps = {
  project: string;
  task: ProjectTask;
  slug: string;
  runs: Record<string, TaskRunState>;
  activeTerminal: string | undefined;
  byName: Map<string, ProjectTask>;
  slugByName: Map<string, string>;
  onRunOrStop: (name: string, run: TaskRunState | undefined) => void;
};

function TaskRow({ project, task, slug, runs, activeTerminal, byName, slugByName, onRunOrStop }: TaskRowProps) {
  const run = runs[taskRunKey(project, task.name)];
  const running = Boolean(run?.running);
  const active = Boolean(run?.terminalKey) && run?.terminalKey === activeTerminal;
  const failure = runFailure(run);
  const completed = Boolean(run?.terminalKey && !running && !run?.stopped && !run?.error && (run?.exitCode === 0 || run?.exitCode == null));
  const compound = task.dependsOn.length > 0;
  const summary = compound
    ? `Runs ${task.dependsOn.length} ${task.dependsOn.length === 1 ? "task" : "tasks"}${task.dependsOn.length > 1 ? ` in ${task.dependsOrder}` : ""}${task.command ? ", then its command" : ""}`
    : "";
  const title = [task.command || summary, task.detail, run?.error].filter(Boolean).join("\n");
  return (
    <div id={`task-item-${slug}`}>
      <div
        id={`task-row-${slug}`}
        title={title}
        onClick={() => useTasks.getState().show(project, task.name)}
        className={cn("flex w-full cursor-pointer items-center gap-2 px-3 py-0.5 text-left text-xs", active ? "bg-zinc-900 text-zinc-100" : "text-zinc-300 hover:bg-zinc-900/70")}
      >
        <span id={`task-color-${slug}`} className={cn("size-2 shrink-0 rounded-full", running && "agent-pulse")} style={{ backgroundColor: task.color }} />
        <span id={`task-text-${slug}`} className="flex min-w-0 flex-1 flex-col">
          <span id={`task-name-${slug}`} className="flex min-w-0 items-center gap-1.5">
            <span id={`task-label-${slug}`} className="min-w-0 truncate">
              {task.name}
            </span>
            {task.isDefault ? (
              <span id={`task-default-${slug}`} className="shrink-0 rounded bg-zinc-800 px-1 text-[9px] tracking-wide text-zinc-400 uppercase">
                default
              </span>
            ) : null}
          </span>
        </span>
        {failure ? (
          <span id={`task-exit-${slug}`} className="shrink-0 text-[10px] text-red-400 tabular-nums">
            {failure}
          </span>
        ) : null}
        {completed ? (
          <span id={`task-complete-${slug}`} className="shrink-0 text-[10px] text-emerald-400">
            Complete
          </span>
        ) : null}
        {running && (
          <button
            id={`task-rerun-${slug}`}
            type="button"
            title={`Rerun ${task.name}`}
            aria-label={`Rerun ${task.name}`}
            onClick={(event) => {
              event.stopPropagation();
              onRunOrStop(task.name, undefined);
            }}
            className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <RefreshCw size={11} />
          </button>
        )}
        <button
          id={`task-run-${slug}`}
          type="button"
          title={running ? "Stop" : compound ? "Run with its dependencies" : "Run in terminal"}
          aria-label={running ? `Stop ${task.name}` : `Run ${task.name}`}
          onClick={(event) => {
            event.stopPropagation();
            onRunOrStop(task.name, run);
          }}
          className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          {running ? <Square id={`task-stop-icon-${slug}`} size={11} /> : <Play id={`task-play-icon-${slug}`} size={12} />}
        </button>
      </div>
      {compound ? (
        <ul id={`task-deps-${slug}`} className="ml-5 border-l border-zinc-800">
          {task.dependsOn.map((name, index) => {
            const dependency = byName.get(name);
            const depSlug = `${slug}-${slugByName.get(name) ?? "task"}`;
            const depRun = runs[taskRunKey(project, name)];
            const depRunning = Boolean(depRun?.running);
            const depActive = Boolean(depRun?.terminalKey) && depRun?.terminalKey === activeTerminal;
            const depFailure = runFailure(depRun);
            const depCompound = (dependency?.dependsOn.length ?? 0) > 0;
            return (
              <li
                id={`task-dep-${depSlug}`}
                key={name}
                title={dependency?.command || name}
                onClick={() => useTasks.getState().show(project, name)}
                className={cn(
                  "flex cursor-pointer items-center gap-1.5 py-0.5 pr-3 pl-2 text-[0.6875rem]",
                  depActive ? "bg-zinc-900 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900/70 hover:text-zinc-200",
                )}
              >
                {task.dependsOrder === "sequence" ? (
                  <span id={`task-dep-step-${depSlug}`} className="w-3 shrink-0 text-right text-[10px] text-zinc-600 tabular-nums">
                    {index + 1}
                  </span>
                ) : null}
                <span
                  id={`task-dep-color-${depSlug}`}
                  className={cn("size-1.5 shrink-0 rounded-full", depRunning && "agent-pulse", depRun?.ready && depRunning && "ring-1 ring-emerald-400/60")}
                  style={{ backgroundColor: dependency?.color }}
                />
                <span id={`task-dep-name-${depSlug}`} className="min-w-0 flex-1 truncate">
                  {name}
                </span>
                {depFailure ? (
                  <span id={`task-dep-exit-${depSlug}`} className="shrink-0 text-[10px] text-red-400 tabular-nums">
                    {depFailure}
                  </span>
                ) : null}
                <button
                  id={`task-dep-run-${depSlug}`}
                  type="button"
                  title={depRunning ? "Stop" : depCompound ? "Run with its dependencies" : "Run in terminal"}
                  aria-label={depRunning ? `Stop ${name}` : `Run ${name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRunOrStop(name, depRun);
                  }}
                  className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  {depRunning ? <Square id={`task-dep-stop-icon-${depSlug}`} size={11} /> : <Play id={`task-dep-play-icon-${depSlug}`} size={11} />}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

const TASK_TOOLS = ["list_tasks", "tasks_schema", "run_task", "stop_task", "task_status", "task_log"];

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

function ProjectServers({ servers, error }: { servers: ProjectMcp[]; error: string | null }) {
  if (!error && servers.length === 0) return null;
  return (
    <section id="project-mcp" className="shrink-0 border-b border-zinc-800/80 px-3 py-2">
      <div id="project-mcp-header" className="flex h-6 items-center gap-2">
        <span id="project-mcp-title" className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
          Project MCP
        </span>
      </div>
      {error ? (
        <p id="project-mcp-error" className="text-xs text-amber-300">
          {error}
        </p>
      ) : (
        <ul id="project-mcp-list" className="flex flex-col">
          {servers.map((server) => {
            const slug = slugOf(server.name);
            return (
              <li id={`project-mcp-${slug}`} key={server.name} className="flex h-6 items-center gap-2">
                <span id={`project-mcp-name-${slug}`} className="min-w-0 flex-1 truncate text-xs text-zinc-300">
                  {server.name}
                </span>
                <span id={`project-mcp-transport-${slug}`} className="text-[10px] tracking-wide text-zinc-500 uppercase">
                  {server.transport}
                </span>
                <span id={`project-mcp-state-${slug}`} className={cn("shrink-0 text-[10px] tracking-wide uppercase", server.enabled ? "text-zinc-300" : "text-zinc-600")}>
                  {server.enabled ? "on" : "off"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <p id="project-mcp-copy" className="text-xs text-zinc-500">
        From .ce-ade/mcp.json. Enabled servers reach a new agent session.
      </p>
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

export function TasksPanel({ project, visible = true }: Props) {
  const key = projectKey(project);
  const ade = useTasks((state) => state.loaded[key]);
  const runs = useTasks((state) => state.runs);
  const activeTerminal = useTerminals((state) => state.active[key]);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const tasks = ade?.tasks ?? NO_TASKS;
  const slugByName = useMemo(() => {
    const slugs = taskSlugs(tasks.map((task) => task.name));
    return new Map(tasks.map((task, index) => [task.name, slugs[index] ?? "task"]));
  }, [tasks]);
  const byName = useMemo(() => new Map(tasks.map((task) => [task.name, task])), [tasks]);
  const sections = useMemo(() => taskSections(tasks), [tasks]);
  const showHeaders = sections.some((section) => section.kind);

  const toggleSection = (kind: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  };

  const reload = () => {
    setError(null);
    void useTasks.getState().load(project).catch((caught) => setError(messageOf(caught)));
  };

  useEffect(() => {
    let cancelled = false;
    let stamp: string | null = null;
    let busy = false;

    const check = async () => {
      if (cancelled || busy || document.hidden || !visible) return;
      busy = true;
      try {
        const next = await tasksStamp(project);
        if (cancelled) return;
        if (stamp === null) {
          stamp = next;
          return;
        }
        if (next === stamp) return;
        setError(null);
        await useTasks.getState().load(project);
        if (!cancelled) stamp = next;
      } catch (caught) {
        if (!cancelled) setError(messageOf(caught));
      } finally {
        busy = false;
      }
    };

    void check();
    const timer = window.setInterval(() => void check(), TASKS_REFRESH_MS);
    const onVisible = () => {
      if (!document.hidden) void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [project, visible]);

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
      <div id="tasks-panel" data-text-find="" className="flex min-h-0 flex-1 flex-col">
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
      <div id="tasks-panel" data-text-find="" className="flex min-h-0 flex-1 flex-col">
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
    <div id="tasks-panel" data-text-find="" className="flex min-h-0 flex-1 flex-col">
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
      {ade.tasksWarnings.length > 0 ? (
        <ul id="tasks-warnings" className="max-h-24 shrink-0 overflow-y-auto px-3 pb-2 text-xs text-amber-300/90">
          {ade.tasksWarnings.map((warning, index) => (
            <li id={`tasks-warning-${index}`} key={`${index}-${warning}`}>
              {warning}
            </li>
          ))}
        </ul>
      ) : null}

      <TasksMcp tasks={tasks} tasksError={ade?.tasksError ?? null} tasksFile={Boolean(ade?.tasksFile)} />
      <ProjectServers servers={ade.mcp} error={ade.mcpError} />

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
            {sections.map((section) => {
              const open = !collapsed.has(section.kind);
              const sectionId = section.kind ? slugOf(section.kind) : "ungrouped";
              return (
                <section id={`tasks-section-${sectionId}`} key={section.kind || "-"}>
                  {showHeaders ? (
                    <button
                      id={`tasks-section-toggle-${sectionId}`}
                      type="button"
                      aria-expanded={open}
                      onClick={() => toggleSection(section.kind)}
                      className="flex h-6 w-full items-center gap-1 px-2 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase hover:text-zinc-300"
                    >
                      {open ? <ChevronDown id={`tasks-section-open-${sectionId}`} size={12} /> : <ChevronRight id={`tasks-section-closed-${sectionId}`} size={12} />}
                      <span id={`tasks-section-title-${sectionId}`} className="min-w-0 flex-1 truncate text-left">
                        {sectionTitle(section.kind)}
                      </span>
                      <span id={`tasks-section-count-${sectionId}`} className="tabular-nums">
                        {section.tasks.length}
                      </span>
                    </button>
                  ) : null}
                  {open
                    ? section.tasks.map((task) => (
                        <TaskRow
                          key={task.name}
                          project={project}
                          task={task}
                          slug={slugByName.get(task.name) ?? "task"}
                          runs={runs}
                          activeTerminal={activeTerminal}
                          byName={byName}
                          slugByName={slugByName}
                          onRunOrStop={runOrStop}
                        />
                      ))
                    : null}
                </section>
              );
            })}
          </div>
      )}
    </div>
  );
}
