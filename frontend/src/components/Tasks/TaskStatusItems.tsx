import { useMemo } from "react";
import { Square } from "lucide-react";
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
  if (!path || tasks.length === 0) return null;

  return (
    <div id="status-group-tasks" className="flex h-full min-w-0 flex-1 items-stretch overflow-x-auto">
      {tasks.map((task) => {
        const slug = task.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "task";
        const run = runs[taskRunKey(path, task.name)];
        const running = Boolean(run?.running);
        const failed = Boolean(run?.error);
        const busy = run?.state === "restarting" || run?.state === "stopping" || run?.state === "starting";
        const primary = busy ? `${task.name} is ${run.state}` : `${running ? "Restart" : "Run"} ${task.name}`;
        const stop = `${run?.state === "restarting" ? "Cancel restart of" : "Stop"} ${task.name}`;
        const report = (error: unknown) => toastError(messageOf(error), task.name);
        return (
          <div key={task.name} className="flex h-full shrink-0 items-center">
            <button
              id={`status-task-${slug}`}
              type="button"
              title={`${primary}\n${run?.error || task.command || task.dependsOn.join(", ")}`}
              aria-label={primary}
              disabled={busy}
              onClick={() => {
                void useTasks.getState().run(path, task.name).catch(report);
              }}
              className="flex h-full shrink-0 cursor-pointer items-center px-1.5 whitespace-nowrap hover:bg-zinc-800"
            >
              <span
                id={`status-task-name-${slug}`}
                className={cn("max-w-28 truncate", failed ? "text-red-300" : running && "agent-pulse")}
                style={failed ? undefined : { color: task.color }}
              >
                {task.name}
              </span>
            </button>
            {running && (
              <button
                id={`status-task-stop-${slug}`}
                type="button"
                aria-label={stop}
                title={stop}
                disabled={run?.state === "stopping"}
                onClick={() => void useTasks.getState().stop(path, task.name).catch(report)}
                className="flex h-full items-center px-1 hover:bg-zinc-800 disabled:opacity-50"
              >
                <Square size={10} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
