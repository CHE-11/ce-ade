import { ChevronLeft, ChevronRight, ChevronUp, Play, Search } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toastError } from "../../lib/stores/toasts";
import { messageOf } from "../../lib/tree";
import type { ProjectTask } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { projectKey } from "../../lib/paths";
import { useActiveProject } from "../../lib/stores/projects";
import { useSettings } from "../../lib/stores/settings";
import { taskRunKey, useTasks } from "../../lib/stores/tasks";

const NO_TASKS: ProjectTask[] = [];

type StatusItem = ProjectTask | { kind: string; tasks: ProjectTask[] };

function statusItems(tasks: ProjectTask[]) {
  const items: StatusItem[] = [];
  const groups = new Map<string, ProjectTask[]>();
  for (const task of tasks) {
    if (!task.statusBar) continue;
    if (!task.group || task.groupOptions?.groupInTaskbar === false) {
      items.push(task);
      continue;
    }
    let members = groups.get(task.group);
    if (!members) {
      members = [];
      groups.set(task.group, members);
      items.push({ kind: task.group, tasks: members });
    }
    members.push(task);
  }
  return items;
}

function groupLabel(kind: string, options: ProjectTask["groupOptions"]) {
  return options?.name ?? (kind.charAt(0).toUpperCase() + kind.slice(1));
}

function slugOf(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "task";
}

function positionAbove(panel: HTMLDivElement | null, trigger: HTMLElement | null, widthRem: number) {
  if (!panel || !trigger) return;
  const rect = trigger.getBoundingClientRect();
  panel.style.left = `clamp(8px, ${rect.left + rect.width / 2}px - ${widthRem / 2}rem, 100vw - ${widthRem}rem - 8px)`;
  panel.style.bottom = `${window.innerHeight - rect.top + 4}px`;
}

function TaskGroup({ kind, options, children }: { kind: string; options: ProjectTask["groupOptions"]; children: ReactNode }) {
  const id = `status-task-group-${useId()}`;
  const label = groupLabel(kind, options);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        id={id}
        ref={trigger}
        type="button"
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={`${id}-popover`}
        popoverTarget={`${id}-popover`}
        style={options?.color ? { color: options.color } : undefined}
        className="flex h-full shrink-0 cursor-pointer items-center gap-1 px-1.5 hover:bg-zinc-800 focus-visible:outline-1 focus-visible:-outline-offset-1"
        onClick={(event) => positionAbove(panel.current, event.currentTarget, 16)}
      >
        <span id={`${id}-label`} className="max-w-28 truncate">{label}</span>
        <ChevronUp id={`${id}-icon`} size={12} aria-hidden="true" />
      </button>
      <div
        id={`${id}-popover`}
        ref={panel}
        popover="auto"
        role="dialog"
        aria-label={label}
        data-covers-browser={open ? "" : undefined}
        onBeforeToggle={(event) => {
          if (event.newState === "open") positionAbove(panel.current, trigger.current, 16);
        }}
        onToggle={(event) => setOpen(event.currentTarget.matches(":popover-open"))}
        className="fixed inset-auto m-0 max-h-[calc(100vh-4rem)] w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 p-1 text-xs text-zinc-200 shadow-xl"
      >
        {children}
      </div>
    </>
  );
}

/** Tasks for the active project that are shown on the status bar. */
export function TaskStatusItems() {
  const project = useActiveProject();
  const path = project?.path ?? null;
  const key = path ? projectKey(path) : "";
  const loaded = useTasks((state) => (path ? state.loaded[key]?.tasks : undefined)) ?? NO_TASKS;
  const items = useMemo(() => statusItems(loaded), [loaded]);
  const runs = useTasks((state) => state.runs);
  const tasksView = useSettings((state) => state.statusBarTasksView);
  const group = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const popoverTrigger = useRef<HTMLButtonElement>(null);
  const popoverPanel = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [overflow, setOverflow] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);

  useLayoutEffect(() => {
    if (tasksView === "popover") {
      setOverflow(false);
      return;
    }
    const container = group.current;
    const strip = row.current;
    if (!container || !strip) return;
    const measure = () => setOverflow(strip.getBoundingClientRect().width > container.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [path, items.length, tasksView]);

  useEffect(() => {
    if (popoverPanel.current?.matches(":popover-open")) {
      popoverPanel.current.hidePopover();
    }
  }, [path]);

  if (!path || items.length === 0) return null;

  const taskButton = (task: ProjectTask, inPanel: boolean) => {
    const prefix = inPanel ? "status-popup-task" : "status-task";
    const slug = slugOf(task.name);
    const run = runs[taskRunKey(path, task.name)];
    const running = Boolean(run?.running);
    const failed = Boolean(run?.error);
    const busy = run?.state === "restarting" || run?.state === "stopping" || run?.state === "starting";
    const primary = busy ? `${task.name} is ${run.state}` : `${running ? "Restart" : "Run"} ${task.name}`;
    const statusText = busy ? run.state : failed ? "failed" : running ? "running" : null;
    const report = (error: unknown) => toastError(messageOf(error), task.name);
    return (
      <button
        id={`${prefix}-${slug}`}
        key={task.name}
        type="button"
        title={`${primary}\n${run?.error || task.command || task.dependsOn.join(", ")}`}
        aria-label={primary}
        disabled={busy}
        onClick={(event) => {
          if (inPanel) event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
          void useTasks.getState().run(path, task.name).catch(report);
        }}
        className={cn(
          "flex cursor-pointer items-center whitespace-nowrap hover:bg-zinc-800 focus-visible:outline-1 focus-visible:-outline-offset-1 disabled:opacity-50",
          inPanel ? "h-7 w-full justify-between gap-2 rounded px-2 text-left" : "h-full shrink-0 px-1.5",
        )}
      >
        <span
          id={`${prefix}-name-${slug}`}
          className={cn("min-w-0 truncate", !inPanel && "max-w-28", failed ? "text-red-300" : running && "agent-pulse")}
          style={failed ? undefined : { color: task.color }}
        >
          {task.name}
        </span>
        {inPanel && statusText ? (
          <span
            id={`${prefix}-state-${slug}`}
            className={cn("shrink-0 text-[10px] capitalize", failed ? "text-red-400" : "text-zinc-400")}
          >
            {statusText}
          </span>
        ) : null}
      </button>
    );
  };

  if (tasksView === "popover") {
    const filter = query.trim().toLowerCase();
    const matches = (task: ProjectTask) => !filter || task.name.toLowerCase().includes(filter);
    const standalone: ProjectTask[] = [];
    const grouped: { kind: string; tasks: ProjectTask[] }[] = [];
    let totalTasks = 0;
    let runningCount = 0;
    for (const item of items) {
      if ("kind" in item) {
        const tasks = filter ? item.tasks.filter(matches) : item.tasks;
        if (tasks.length) grouped.push({ kind: item.kind, tasks });
        totalTasks += item.tasks.length;
        for (const task of item.tasks) {
          if (runs[taskRunKey(path, task.name)]?.running) runningCount += 1;
        }
      } else {
        if (matches(item)) standalone.push(item);
        totalTasks += 1;
        if (runs[taskRunKey(path, item.name)]?.running) runningCount += 1;
      }
    }
    const matchCount = grouped.reduce((count, section) => count + section.tasks.length, standalone.length);
    const triggerLabel = runningCount > 0 ? `Tasks (${runningCount} running)` : `Tasks (${totalTasks})`;
    return (
      <div id="status-group-tasks" className="flex h-full min-w-0 flex-1 items-stretch justify-center">
        <button
          id="status-tasks-popover-trigger"
          ref={popoverTrigger}
          type="button"
          title={triggerLabel}
          aria-label={triggerLabel}
          aria-haspopup="dialog"
          aria-expanded={popoverOpen}
          aria-controls="status-tasks-popover"
          popoverTarget="status-tasks-popover"
          onClick={(event) => positionAbove(popoverPanel.current, event.currentTarget, 18)}
          className="flex h-full shrink-0 cursor-pointer items-center gap-1 px-1.5 whitespace-nowrap hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-sky-500"
        >
          <Play
            id="status-tasks-popover-icon"
            className={cn("size-[1.05em]", runningCount > 0 && "text-sky-400 agent-pulse")}
            aria-hidden="true"
          />
          <span id="status-tasks-popover-label">Tasks</span>
          {runningCount > 0 ? (
            <span id="status-tasks-popover-running" className="tabular-nums text-sky-400">
              ({runningCount})
            </span>
          ) : null}
          <ChevronUp id="status-tasks-popover-chevron" size={12} aria-hidden="true" />
        </button>
        <div
          id="status-tasks-popover"
          ref={popoverPanel}
          popover="auto"
          role="dialog"
          aria-labelledby="status-tasks-popover-title"
          data-covers-browser={popoverOpen ? "" : undefined}
          onBeforeToggle={(event) => {
            if (event.newState === "open") positionAbove(popoverPanel.current, popoverTrigger.current, 18);
          }}
          onToggle={(event) => {
            const open = event.currentTarget.matches(":popover-open");
            setPopoverOpen(open);
            if (open) searchInput.current?.focus();
            else setQuery("");
          }}
          className="fixed inset-auto m-0 max-h-[calc(100vh-4rem)] w-72 max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 p-1.5 text-xs text-zinc-200 shadow-xl [&:popover-open]:flex"
        >
          <div
            id="status-tasks-popover-header"
            className="mb-1 flex shrink-0 items-center gap-2 border-b border-zinc-800 px-2 focus-within:border-sky-500"
          >
            <span id="status-tasks-popover-title" className="sr-only">
              Tasks
            </span>
            <Search id="status-tasks-popover-search-icon" size={14} aria-hidden="true" className="text-zinc-400" />
            <input
              id="status-tasks-popover-search"
              ref={searchInput}
              type="search"
              aria-label="Search tasks"
              aria-controls="status-tasks-popover-list"
              placeholder="Search tasks…"
              className="h-8 min-w-0 flex-1 bg-transparent text-zinc-100 outline-none placeholder:text-zinc-400"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            <span id="status-tasks-popover-count" role="status" className="text-[11px] tabular-nums text-zinc-400">
              {filter ? `${matchCount} of ${totalTasks}` : totalTasks}
            </span>
          </div>
          <div id="status-tasks-popover-list" className="overflow-y-auto">
            {matchCount === 0 && (
              <div id="status-tasks-popover-empty" className="px-2 py-3 text-center text-zinc-400">
                No matching tasks
              </div>
            )}
            {standalone.length > 0 ? (
              <div id="status-tasks-popover-ungrouped" className="flex flex-col">
                {standalone.map((task) => taskButton(task, true))}
              </div>
            ) : null}
            {grouped.map((section, index) => {
              const slug = slugOf(section.kind);
              const options = section.tasks[0]?.groupOptions;
              const label = groupLabel(section.kind, options);
              return (
                <div
                  id={`status-tasks-popover-group-${slug}`}
                  key={`group:${section.kind}`}
                  className={cn(
                    "flex flex-col",
                    (standalone.length > 0 || index > 0) && "mt-1.5 border-t border-zinc-800/80 pt-1.5",
                  )}
                >
                  <div
                    id={`status-tasks-popover-group-${slug}-heading`}
                    style={options?.color ? { color: options.color } : undefined}
                    className="flex items-center gap-1.5 px-2 py-1 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase"
                  >
                    <span id={`status-tasks-popover-group-${slug}-label`} className="truncate">
                      {label}
                    </span>
                  </div>
                  {section.tasks.map((task) => taskButton(task, true))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  const scrollButton = (direction: "left" | "right") => {
    const Icon = direction === "left" ? ChevronLeft : ChevronRight;
    const label = `Scroll tasks ${direction}`;
    return (
      <button id={`status-tasks-scroll-${direction}`} type="button" title={label} aria-label={label}
        className="shrink-0 cursor-pointer px-0.5 hover:bg-zinc-800 focus-visible:outline-1 focus-visible:-outline-offset-1"
        onClick={() => {
          const view = scroller.current;
          if (view) view.scrollBy((direction === "left" ? -1 : 1) * view.clientWidth * 0.8, 0);
        }}>
        <Icon size={12} aria-hidden="true" />
      </button>
    );
  };

  return (
    <div id="status-group-tasks" ref={group} className="flex h-full min-w-[4em] flex-1 justify-center overflow-hidden">
      {overflow && scrollButton("left")}
      <div id="status-tasks-scroll" key={path} ref={scroller} className="min-w-0 overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
        <div id="status-task-row" ref={row} className="flex h-full w-max gap-[var(--status-bar-task-gap)]">
          {items.map(item => "kind" in item ? (
            <TaskGroup key={`group:${item.kind}`} kind={item.kind} options={item.tasks[0]?.groupOptions}>
              {item.tasks.map(task => taskButton(task, true))}
            </TaskGroup>
          ) : taskButton(item, false))}
        </div>
      </div>
      {overflow && scrollButton("right")}
    </div>
  );
}
