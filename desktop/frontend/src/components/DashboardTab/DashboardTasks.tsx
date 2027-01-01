import { Activity, ChevronDown, Square, SquareTerminal } from "lucide-react";
import { useCallback, useState } from "react";
import { openSavedProject } from "../../lib/open-project";
import { fileName, projectKey } from "../../lib/paths";
import { useLayout } from "../../lib/stores/layout";
import { useTasks, type TaskRunState } from "../../lib/stores/tasks";
import { useTerminals } from "../../lib/stores/terminals";
import { toastError, toastInfo } from "../../lib/stores/toasts";
import { messageOf } from "../../lib/tree";
import { Button } from "../Button";
import { ContextMenu } from "../ContextMenu";
import type { Dashboard } from "./useDashboard";

type Props = { places: Dashboard["places"]; onShowAgent: () => void; onOpenRuns?: () => void };

function status(run: TaskRunState) {
  switch (run.state) {
    case "starting": return "Starting";
    case "restarting": return "Restarting";
    case "stopping": return "Stopping";
    case "ready": return "Ready";
    default: return run.ready ? "Ready" : "Running";
  }
}

export function DashboardTasks({ places, onShowAgent, onOpenRuns }: Props) {
  const runs = useTasks((state) => state.runs);
  const terminals = useTerminals((state) => state.terminals);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const close = useCallback(() => {
    setMenu(null);
    document.getElementById("dashboard-tasks")?.focus({ preventScroll: true });
  }, []);

  // Live runs include temporary tasks and parallel copies that have no saved task definition.
  const running = Object.entries(runs).filter(([, run]) => run.running && !run.stopped);
  const projects = new Map(places.map((place) => [projectKey(place.path), place]));
  return (
    <>
      <Button
        id="dashboard-tasks"
        size="sm"
        variant="secondary"
        aria-haspopup="menu"
        aria-expanded={Boolean(menu)}
        aria-label={`Running tasks (${running.length})`}
        title="Running terminal tasks across all projects"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu({ x: rect.right, y: rect.bottom + 4 });
        }}
      >
        <SquareTerminal id="dashboard-tasks-icon" size={14} />
        <span id="dashboard-tasks-label">Running tasks</span>
        <span id="dashboard-tasks-count" className="tabular-nums">{running.length}</span>
        <ChevronDown id="dashboard-tasks-chevron" size={12} />
      </Button>
      {menu && (
        <ContextMenu
          id="dashboard-tasks-menu"
          label="Running tasks"
          x={menu.x}
          y={menu.y}
          alignRight
          onClose={close}
          className="max-h-[60vh] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto p-1"
        >
          {!running.length && (
            <p id="dashboard-tasks-empty" role="status" className="px-2 py-3 text-xs text-zinc-400">No terminal tasks running.</p>
          )}
          {running.map(([key, run]) => {
            const [owner, name] = key.split("\n");
            const project = projects.get(owner);
            const label = project?.name || fileName(owner) || owner;
            const tab = terminals.find((t) => t.project === owner && t.task === name && t.taskRunId === run.generation && !t.exited);
            const id = "dashboard-task-" + encodeURIComponent(key);
            return (
              <div id={id + "-row"} key={key} className="flex items-center gap-1 rounded hover:bg-zinc-800/70">
                <button
                  id={id}
                  type="button"
                  role="menuitem"
                  disabled={!project || !tab}
                  title={`${name}\n${project?.path ?? owner}\n${project && tab ? "Open terminal" : "Terminal unavailable in this window"}`}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded px-2 py-1.5 text-left text-xs enabled:hover:bg-zinc-800 focus-visible:bg-zinc-800 focus-visible:outline-1 focus-visible:outline-sky-500"
                  onClick={async () => {
                    if (!project || !tab) return;
                    const trigger = document.getElementById("dashboard-tasks");
                    close();
                    try {
                      if (!await openSavedProject(project.id) || !trigger?.isConnected) return;
                      // The same terminal key can be reused while a project switch awaits confirmation.
                      const current = useTasks.getState().runs[key];
                      const store = useTerminals.getState();
                      if (!current?.running || current.generation !== run.generation ||
                        !store.terminals.some((t) => t.sessionKey === tab.sessionKey && !t.exited)) {
                        toastInfo("This task is no longer running.", name);
                        return;
                      }
                      useLayout.getState().showTool("terminal");
                      store.activate(project.path, tab.key, true);
                      onShowAgent();
                    } catch (error) {
                      toastError(messageOf(error), "Could not open task terminal");
                    }
                  }}
                >
                  <span id={id + "-details"} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <span id={id + "-name"} className="block text-zinc-100">{name}</span>
                    <span id={id + "-project"} className="block text-zinc-400">{label}</span>
                  </span>
                  <span id={id + "-status"} className="shrink-0 text-zinc-400">{status(run)}</span>
                </button>
                {project ? (
                  <button
                    id={id + "-stop"}
                    type="button"
                    title={`Stop ${name}`}
                    aria-label={`Stop ${name}`}
                    onClick={() => void useTasks.getState().stop(project.path, name).catch((e) => toastError(messageOf(e), "Could not stop task"))}
                    className="mr-1 flex size-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-700 hover:text-red-300 focus-visible:outline-1 focus-visible:outline-sky-500"
                  >
                    <Square id={id + "-stop-icon"} size={11} />
                  </button>
                ) : null}
              </div>
            );
          })}
          {onOpenRuns ? (
            <div id="dashboard-tasks-footer" className="mt-1 border-t border-zinc-800 pt-1">
              <button
                id="dashboard-tasks-manage"
                type="button"
                role="menuitem"
                onClick={() => {
                  close();
                  onOpenRuns();
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-sky-300 hover:bg-zinc-800 focus-visible:bg-zinc-800 focus-visible:outline-1 focus-visible:outline-sky-500"
              >
                <Activity id="dashboard-tasks-manage-icon" size={13} />
                Manage all in Runs & Tasks
              </button>
            </div>
          ) : null}
        </ContextMenu>
      )}
    </>
  );
}
