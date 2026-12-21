import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { toastError } from "../../lib/stores/toasts";
import { messageOf } from "../../lib/tree";
import type { ProjectTask } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { projectKey } from "../../lib/paths";
import { useActiveProject } from "../../lib/stores/projects";
import { taskRunKey, useTasks } from "../../lib/stores/tasks";

const NO_TASKS: ProjectTask[] = [];

/** Tasks for the active project that are shown on the status bar. */
export function TaskStatusItems() {
  const project = useActiveProject();
  const path = project?.path ?? null;
  const key = path ? projectKey(path) : "";
  const loaded = useTasks((state) => (path ? state.loaded[key]?.tasks : undefined)) ?? NO_TASKS;
  const tasks = useMemo(() => loaded.filter((task) => task.statusBar), [loaded]);
  const runs = useTasks((state) => state.runs);
  const group = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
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
  }, [path, tasks.length]);

  if (!path || tasks.length === 0) return null;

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
          onClick={() => {
            if (inPanel) panel.current?.hidePopover();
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

  return (
    <div id="status-group-tasks" ref={group} className="relative flex h-full min-w-[4em] flex-1 justify-center overflow-hidden">
      {/* Keep the full row measurable even while the popover button is shown. */}
      <div id="status-task-row" ref={row} inert={overflow}
        className={cn("flex h-full w-max shrink-0 gap-[var(--status-bar-task-gap)]", overflow && "invisible absolute")}>
        {tasks.map(task => taskButton(task, false))}
      </div>
      {overflow && (
        <>
          <button id="status-tasks-button" type="button" title="Tasks" aria-label="Tasks" aria-haspopup="dialog"
            popoverTarget="status-tasks-popover"
            className="flex h-full items-center px-1 hover:bg-zinc-800 focus-visible:outline-1 focus-visible:-outline-offset-1"
            onClick={event => {
              if (!panel.current) return;
              const rect = event.currentTarget.getBoundingClientRect();
              panel.current.style.left = `clamp(8px, ${rect.left + rect.width / 2}px - 8rem, 100vw - 16rem - 8px)`;
              panel.current.style.bottom = `${window.innerHeight - rect.top + 4}px`;
            }}>
            Tasks
          </button>
          <div id="status-tasks-popover" key={path} ref={panel} popover="auto" role="dialog" aria-label="Tasks"
            className="fixed inset-auto m-0 max-h-[calc(100vh-4rem)] w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 p-1 text-xs text-zinc-200 shadow-xl">
            {tasks.map(task => taskButton(task, true))}
          </div>
        </>
      )}
    </div>
  );
}
