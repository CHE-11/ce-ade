import type { ProjectTask } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { projectKey } from "../../lib/paths";
import { useActiveProject } from "../../lib/stores/projects";
import { taskRunKey, useTasks } from "../../lib/stores/tasks";

const NO_TASKS: ProjectTask[] = [];
const NO_PINS: string[] = [];

/** Pinned tasks, tasks marked statusBar in tasks.yml, and any task that is running. */
export function TaskStatusItems() {
  const project = useActiveProject();
  const path = project?.path ?? null;
  const key = path ? projectKey(path) : "";
  const tasks = useTasks((state) => (path ? state.loaded[key]?.tasks : undefined)) ?? NO_TASKS;
  const pins = useTasks((state) => (path ? state.pins[key] : undefined)) ?? NO_PINS;
  const runs = useTasks((state) => state.runs);
  if (!path || tasks.length === 0) return null;

  const shown = tasks.filter((task) => task.statusBar || pins.includes(task.name) || runs[taskRunKey(path, task.name)]?.running);
  if (shown.length === 0) return null;

  return (
    <div id="status-group-tasks" className="flex h-full items-stretch">
      {shown.map((task) => {
        const slug = task.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "task";
        const run = runs[taskRunKey(path, task.name)];
        const running = Boolean(run?.running);
        const failed = Boolean(run && !running && run.error);
        return (
          <button
            id={`status-task-${slug}`}
            key={task.name}
            type="button"
            title={running ? `${task.name} — click to stop` : failed ? `${task.name} — ${run?.error}` : `${task.name} — click to run\n${task.command}`}
            onClick={() => {
              const action = running ? useTasks.getState().stop(path, task.name) : useTasks.getState().run(path, task.name);
              void action.catch(() => undefined);
            }}
            className={cn("flex h-full shrink-0 cursor-pointer items-center gap-1 px-1.5 whitespace-nowrap hover:bg-zinc-800 hover:text-zinc-100", failed ? "text-red-300" : running ? "text-zinc-200" : "text-zinc-400")}
          >
            <span id={`status-task-color-${slug}`} className={cn("size-2 shrink-0 rounded-full", running && "agent-pulse")} style={{ backgroundColor: task.color }} />
            <span id={`status-task-name-${slug}`} className="max-w-28 truncate">
              {task.name}
            </span>
          </button>
        );
      })}
    </div>
  );
}
