import { useMemo } from "react";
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
        const failed = Boolean(run && !running && run.error);
        return (
          <button
            id={`status-task-${slug}`}
            key={task.name}
            type="button"
            title={
              running
                ? `${task.name} — click to stop`
                : failed
                  ? `${task.name} — ${run?.error}`
                  : `${task.name} — click to run\n${task.command || `Runs ${task.dependsOn.join(", ")}`}`
            }
            onClick={() => {
              const action = running ? useTasks.getState().stop(path, task.name) : useTasks.getState().run(path, task.name);
              void action.catch(() => undefined);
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
        );
      })}
    </div>
  );
}
