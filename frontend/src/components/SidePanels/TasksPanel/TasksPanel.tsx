import { watchTaskConfig } from "../../../lib/runtime/task-config";
import { useShallow } from "zustand/react/shallow";
import { PanelRows, usePanelScroll } from "../../PanelRows";
import { BookOpen, ChevronDown, ChevronRight, FilePen, Play, RefreshCw, Square } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ProjectMcp, ProjectTask } from "../../../../../types/workbench";
import { cn } from "../../../lib/cn";
import { useEditor } from "../../../lib/stores/editor";
import { taskRunKey, useTasks, type TaskRunState } from "../../../lib/stores/tasks";
import { useTerminals } from "../../../lib/stores/terminals";
import { messageOf } from "../../../lib/tree";
import { projectKey } from "../../../lib/paths";
import { writeTextFile } from "../../../lib/workbench-client";

const TASKS_TEMPLATE = `# Each task is a name, a shell command, and a color.
# Keys follow VS Code tasks.json: dependsOn, dependsOrder, group, detail,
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
    if (!task.showInPanel) continue;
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
  if (!run || run.stopped) return null;
  if (run.exitCode != null && run.exitCode !== 0) return String(run.exitCode);
  return run.error ? "!" : null;
}

type TaskRowProps = {
  project: string;
  task: ProjectTask;
  slug: string;
  byName: Map<string, ProjectTask>;
  slugByName: Map<string, string>;
  onAction: (name: string, action: "run" | "restart" | "stop") => void;
};

function TaskControls({ name, slug, run, onAction, child = false }: {
  name: string; slug: string; run?: TaskRunState; onAction: TaskRowProps["onAction"]; child?: boolean;
}) {
  const prefix = child ? "task-dep" : "task";
  const busy = run?.state === "stopping" || run?.state === "restarting" || run?.state === "starting";
  const active = !!run?.running;
  const action = active ? "restart" : "run";
  const primary = active ? "Restart" : run ? "Run again" : "Run";
  const stop = run?.state === "restarting" ? "Cancel restart" : "Stop";
  const style = "flex size-5 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50";
  return <>
    {busy && <span className="text-[10px] capitalize text-zinc-400">{run?.state}</span>}
    <button type="button" id={`${prefix}-${active ? "rerun" : "run"}-${slug}`}
      title={`${primary} ${name}`} aria-label={`${primary} ${name}`} disabled={busy}
      className={style} onClick={event => { event.stopPropagation(); onAction(name, action); }}>
      {active ? <RefreshCw size={11} className={busy ? "animate-spin" : ""} /> : <Play id={`${prefix}-play-icon-${slug}`} size={12} />}
    </button>
    {active && <button type="button" id={`${prefix}-run-${slug}`} title={`${stop} ${name}`}
      aria-label={`${stop} ${name}`} disabled={run?.state === "stopping"} className={style}
      onClick={event => { event.stopPropagation(); onAction(name, "stop"); }}>
      <Square id={`${prefix}-stop-icon-${slug}`} size={11} />
    </button>}
  </>;
}

const taskUnits = (task: ProjectTask) => 1 + task.dependsOn.length;

function TaskRow({ project, task, slug, byName, slugByName, onAction }: TaskRowProps) {
  const keys = useMemo(() => [task.name, ...task.dependsOn].map(name => taskRunKey(project, name)), [project, task]);
  const runs = useTasks(useShallow(state => keys.map(key => state.runs[key])));
  const run = runs[0];
  const key = projectKey(project);
  const activeTerminal = useTerminals(state => {
    const active = state.active[key];
    return active && runs.some(item => item?.terminalKey === active) ? active : undefined;
  });
  const running = Boolean(run?.running);
  const active = Boolean(run?.terminalKey) && run?.terminalKey === activeTerminal;
  const failure = runFailure(run);
  const completed = run?.state === "completed";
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
        className={cn("flex h-6 w-full cursor-pointer items-center gap-2 px-3 py-0.5 text-left text-xs", active ? "bg-zinc-900 text-zinc-100" : "text-zinc-300 hover:bg-zinc-900/70")}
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
        {compound && run && <span className="shrink-0 text-[10px] text-zinc-400">
          {runs.slice(1).filter(item => item?.running).length}/{task.dependsOn.length} running
        </span>}
        <TaskControls name={task.name} slug={slug} run={run} onAction={onAction} />
      </div>
      {compound ? (
        <ul id={`task-deps-${slug}`} className="ml-5 border-l border-zinc-800">
          {task.dependsOn.map((name, index) => {
            const dependency = byName.get(name);
            const depSlug = `${slug}-${slugByName.get(name) ?? "task"}`;
            const depRun = runs[index + 1];
            const depRunning = Boolean(depRun?.running);
            const depActive = Boolean(depRun?.terminalKey) && depRun?.terminalKey === activeTerminal;
            const depFailure = runFailure(depRun);
            return (
              <li
                id={`task-dep-${depSlug}`}
                key={name}
                title={depRun?.error || dependency?.command || name}
                onClick={() => useTasks.getState().show(project, name)}
                className={cn(
                  "flex h-6 cursor-pointer items-center gap-1.5 py-0.5 pr-3 pl-2 text-[0.6875rem]",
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
                {depRun && !depFailure && ["running", "ready", "completed", "stopped"].includes(depRun.state) &&
                  <span className="text-[10px] capitalize">{depRun.state}</span>}
                <TaskControls child name={name} slug={depSlug} run={depRun} onAction={onAction} />
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

const TASK_TOOLS = ["list_tasks", "tasks_schema", "run_task", "stop_task", "close_task", "task_status", "task_log"];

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
    if (!visible) return;
    return watchTaskConfig(project, () => useTasks.getState().load(project), caught => setError(messageOf(caught)));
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

  const onAction: TaskRowProps["onAction"] = (name, kind) => {
    setError(null);
    const store = useTasks.getState();
    const action = store[kind === "restart" ? "rerun" : kind](project, name);
    void action.catch((caught) => setError(messageOf(caught)));
  };

  const scrollRef = usePanelScroll(project);
  if (!visible) return null;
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
        <HeaderButton id="tasks-docs" label="Tasks documentation" onClick={() => useEditor.getState().openDocs("home")}>
          <BookOpen id="tasks-docs-icon" size={14} />
        </HeaderButton>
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
          <div id="tasks-list" ref={scrollRef} data-panel-scroll="" className="min-h-0 flex-1 overflow-y-auto py-1">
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
                    ? <PanelRows items={section.tasks} height="1.5rem" units={taskUnits}>{task => (
                        <TaskRow
                          key={task.name}
                          project={project}
                          task={task}
                          slug={slugByName.get(task.name) ?? "task"}
                          byName={byName}
                          slugByName={slugByName}
                          onAction={onAction}
                        />
                      )}</PanelRows>
                    : null}
                </section>
              );
            })}
          </div>
      )}
    </div>
  );
}
