import { ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toastError } from "../../lib/stores/toasts";
import { messageOf } from "../../lib/tree";
import type { ProjectTask } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { projectKey } from "../../lib/paths";
import { useActiveProject } from "../../lib/stores/projects";
import { taskRunKey, useTasks } from "../../lib/stores/tasks";

const NO_TASKS: ProjectTask[] = [];

function statusItems(tasks: ProjectTask[]) {
  const items: (ProjectTask | { kind: string; tasks: ProjectTask[] })[] = [];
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

function TaskGroup({ kind, options, children }: { kind: string; options: ProjectTask["groupOptions"]; children: ReactNode }) {
  const id = `status-task-group-${useId()}`;
  const label = options?.name ?? (kind.charAt(0).toUpperCase() + kind.slice(1));
  const panel = useRef<HTMLDivElement>(null);
  return (
    <>
      <button id={id} type="button" title={label} aria-haspopup="dialog" popoverTarget={`${id}-popover`}
        className="flex h-full shrink-0 cursor-pointer items-center gap-1 px-1.5 hover:bg-zinc-800 focus-visible:outline-1 focus-visible:-outline-offset-1"
        onClick={event => {
          if (!panel.current) return;
          const rect = event.currentTarget.getBoundingClientRect();
          panel.current.style.left = `clamp(8px, ${rect.left + rect.width / 2}px - 8rem, 100vw - 16rem - 8px)`;
          panel.current.style.bottom = `${window.innerHeight - rect.top + 4}px`;
        }}>
        {options?.color && (
          <span id={`${id}-color`} className="size-2 shrink-0 rounded-full" style={{ backgroundColor: options.color }} />
        )}
        <span id={`${id}-label`} className="max-w-28 truncate">{label}</span>
        <ChevronUp id={`${id}-icon`} size={12} aria-hidden="true" />
      </button>
      <div id={`${id}-popover`} ref={panel} popover="auto" role="dialog" aria-label={label}
        className="fixed inset-auto m-0 max-h-[calc(100vh-4rem)] w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 p-1 text-xs text-zinc-200 shadow-xl">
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
  const group = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    const container = group.current;
    const strip = row.current;
    if (!container || !strip) return;
    const measure = () => setOverflow(strip.getBoundingClientRect().width > container.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [path, items.length]);

  if (!path || items.length === 0) return null;

  const taskButton = (task: ProjectTask, inPanel: boolean) => {
    const prefix = inPanel ? "status-popup-task" : "status-task";
    const slug = task.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "task";
    const run = runs[taskRunKey(path, task.name)];
    const running = Boolean(run?.running);
    const failed = Boolean(run?.error);
    const busy = run?.state === "restarting" || run?.state === "stopping" || run?.state === "starting";
    const primary = busy ? `${task.name} is ${run.state}` : `${running ? "Restart" : "Run"} ${task.name}`;
    const report = (error: unknown) => toastError(messageOf(error), task.name);
    return (
        <button
          id={`${prefix}-${slug}`}
          key={task.name}
          type="button"
          title={`${primary}\n${run?.error || task.command || task.dependsOn.join(", ")}`}
          aria-label={primary}
          disabled={busy}
          onClick={event => {
            if (inPanel) event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
            void useTasks.getState().run(path, task.name).catch(report);
          }}
          className={cn(
            "flex cursor-pointer items-center whitespace-nowrap hover:bg-zinc-800 focus-visible:outline-1 focus-visible:-outline-offset-1 disabled:opacity-50",
            inPanel ? "h-7 w-full rounded px-2" : "h-full shrink-0 px-1.5",
          )}
        >
          <span
            id={`${prefix}-name-${slug}`}
            className={cn("truncate", !inPanel && "max-w-28", failed ? "text-red-300" : running && "agent-pulse")}
            style={failed ? undefined : { color: task.color }}
          >
            {task.name}
          </span>
        </button>
    );
  };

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
