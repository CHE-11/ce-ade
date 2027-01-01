import { ArrowUpRight, ChevronDown, ExternalLink, FolderGit2, Loader2, Play, RotateCw, Square, SquareTerminal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "../../lib/cn";
import { openAppLink } from "../../lib/open-link";
import { openSavedProject } from "../../lib/open-project";
import { fileName, projectKey } from "../../lib/paths";
import { useLayout } from "../../lib/stores/layout";
import { useTasks, type TaskRunState } from "../../lib/stores/tasks";
import { useTerminals } from "../../lib/stores/terminals";
import { toastError, toastInfo } from "../../lib/stores/toasts";
import { messageOf } from "../../lib/tree";
import { Button } from "../Button";
import { useClock } from "./clock";
import { IconButton, Section } from "./DashboardParts";
import { elapsedLabel } from "./review-queue";
import type { Dashboard } from "./useDashboard";

type Props = {
  id: string;
  data: Dashboard;
  projectId: string | null;
  query: string;
  onShowAgent: () => void;
};

function runStatusLabel(run: TaskRunState) {
  if (!run.running) {
    if (run.stopped) return "Stopped";
    if (run.exitCode === 0) return "Passed";
    if (run.exitCode !== null) return `Exit ${run.exitCode}`;
    return "Exited";
  }
  switch (run.state) {
    case "starting": return "Starting";
    case "restarting": return "Restarting";
    case "stopping": return "Stopping";
    case "ready": return "Ready";
    default: return run.ready ? "Ready" : "Running";
  }
}

export function TasksControlPanel({ id, data, projectId, query, onShowAgent }: Props) {
  const runs = useTasks((state) => state.runs);
  const loaded = useTasks((state) => state.loaded);
  const logs = useTasks((state) => state.logs);
  const terminals = useTerminals((state) => state.terminals);
  const now = useClock(1000);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const needle = query.trim().toLowerCase();
  const projectMap = useMemo(() => new Map(data.places.map((place) => [projectKey(place.path), place])), [data.places]);
  const selectedPlace = projectId ? data.places.find((p) => p.id === projectId) : undefined;

  // Lazy-load tasks for the selected project (or the first 3 projects when viewing all).
  useEffect(() => {
    const targets = selectedPlace ? [selectedPlace] : data.projects.slice(0, 3);
    for (const place of targets) {
      if (!useTasks.getState().loaded[projectKey(place.path)]) {
        void useTasks.getState().load(place.path);
      }
    }
  }, [selectedPlace, data.projects]);

  const runRows = useMemo(() => {
    return Object.entries(runs)
      .filter(([key, run]) => {
        const [owner = "", name = ""] = key.split("\n");
        if (selectedPlace && projectKey(selectedPlace.path) !== owner) return false;
        if (!run.running && run.exitCode === null && !run.stopped) return false;
        if (!needle) return true;
        const place = projectMap.get(owner);
        return `${name} ${place?.name ?? owner} ${run.state} ${run.urls.join(" ")}`.toLowerCase().includes(needle);
      })
      .sort((a, b) => Number(b[1].running) - Number(a[1].running) || (b[1].startedAtMs ?? 0) - (a[1].startedAtMs ?? 0));
  }, [runs, selectedPlace, needle, projectMap]);

  const activeCount = runRows.filter(([, run]) => run.running && !run.stopped).length;

  const openTerminal = async (key: string, run: TaskRunState) => {
    const [owner = "", name = ""] = key.split("\n");
    const place = projectMap.get(owner);
    const tab = terminals.find((t) => t.project === owner && t.task === name && t.taskRunId === run.generation && !t.exited);
    if (!place || !tab) return;
    try {
      if (!await openSavedProject(place.id)) return;
      useLayout.getState().showTool("terminal");
      useTerminals.getState().activate(place.path, tab.key, true);
      onShowAgent();
    } catch (caught) {
      toastError(messageOf(caught), "Could not open task terminal");
    }
  };

  const controlTask = async (action: "run" | "rerun" | "stop", projectPath: string, name: string) => {
    const key = `${projectKey(projectPath)}\n${name}`;
    setBusyKey(key);
    try {
      if (action === "stop") await useTasks.getState().stop(projectPath, name);
      else if (action === "rerun") await useTasks.getState().rerun(projectPath, name);
      else await useTasks.getState().run(projectPath, name);
      if (action === "run") toastInfo(`Started "${name}"`, "Task running");
    } catch (caught) {
      toastError(messageOf(caught), `Could not ${action} task`);
    } finally {
      setBusyKey(null);
    }
  };

  const launcherProjects = selectedPlace ? [selectedPlace] : data.projects;

  return (
    <div id={id} className="space-y-6">
      <Section
        id={`${id}-runs`}
        title="Terminal task runs"
        count={runRows.length}
        action={activeCount ? <span id={`${id}-runs-active`} className="text-[11px] text-sky-300 tabular-nums">{activeCount} running</span> : null}
      >
        {runRows.length ? (
          <div id={`${id}-runs-list`} className="divide-y divide-zinc-800/80 overflow-hidden rounded-lg border border-zinc-800">
            {runRows.map(([key, run]) => {
              const [owner = "", name = ""] = key.split("\n");
              const place = projectMap.get(owner);
              const projectPath = place?.path ?? owner;
              const projectLabel = place?.name || fileName(owner) || owner;
              const tab = terminals.find((t) => t.project === owner && t.task === name && t.taskRunId === run.generation && !t.exited);
              const rid = `${id}-run-${encodeURIComponent(key)}`;
              const isBusy = busyKey === key;
              const logLines = logs[key] ?? [];
              const logsOpen = Boolean(expandedLogs[key]);
              return (
                <div id={rid} key={key} className="bg-zinc-950/40 px-3 py-2.5">
                  <div id={`${rid}-row`} className="flex flex-wrap items-center gap-2">
                    <span
                      id={`${rid}-dot`}
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        run.running ? (run.ready ? "bg-emerald-400" : "bg-sky-400")
                          : run.exitCode === 0 ? "bg-emerald-500/70" : run.stopped ? "bg-zinc-500" : "bg-red-400",
                      )}
                    />
                    <div id={`${rid}-info`} className="min-w-0 flex-1">
                      <div id={`${rid}-head`} className="flex flex-wrap items-center gap-2">
                        <span id={`${rid}-name`} className="truncate text-[13px] font-medium text-zinc-100">{name}</span>
                        <span id={`${rid}-project`} className="truncate text-xs text-zinc-400">{projectLabel}</span>
                        <span
                          id={`${rid}-status`}
                          className={cn(
                            "rounded px-1.5 py-0.5 text-[10px] font-medium",
                            run.running ? (run.ready ? "bg-emerald-500/15 text-emerald-300" : "bg-sky-500/15 text-sky-300")
                              : run.exitCode && run.exitCode !== 0 ? "bg-red-500/15 text-red-300" : "bg-zinc-800 text-zinc-400",
                          )}
                        >
                          {runStatusLabel(run)}
                        </span>
                        {run.running && run.startedAtMs ? (
                          <time id={`${rid}-elapsed`} className="text-[11px] text-zinc-400 tabular-nums">{elapsedLabel(now - run.startedAtMs)}</time>
                        ) : null}
                      </div>
                      {run.urls.length ? (
                        <div id={`${rid}-urls`} className="mt-1 flex flex-wrap items-center gap-2">
                          {run.urls.map((url, idx) => (
                            <button
                              id={`${rid}-url-${idx}`}
                              key={url}
                              type="button"
                              onClick={() => void openAppLink(url).catch((e) => toastError(messageOf(e), "Could not open URL"))}
                              className="inline-flex items-center gap-1 rounded bg-sky-500/10 px-1.5 py-0.5 font-mono text-[11px] text-sky-300 hover:bg-sky-500/20 focus-visible:outline-1 focus-visible:outline-sky-500"
                            >
                              {url}
                              <ExternalLink id={`${rid}-url-${idx}-icon`} size={10} />
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <div id={`${rid}-actions`} className="flex items-center gap-1">
                      {logLines.length ? (
                        <Button
                          id={`${rid}-logs-toggle`}
                          size="xs"
                          variant="ghost"
                          aria-expanded={logsOpen}
                          onClick={() => setExpandedLogs((cur) => ({ ...cur, [key]: !cur[key] }))}
                        >
                          <ChevronDown id={`${rid}-logs-chevron`} size={12} className={cn("motion-safe:transition-transform", logsOpen && "rotate-180")} />
                          Logs
                        </Button>
                      ) : null}
                      {place && tab ? (
                        <Button id={`${rid}-terminal`} size="xs" variant="secondary" onClick={() => void openTerminal(key, run)}>
                          <ArrowUpRight id={`${rid}-terminal-icon`} size={12} /> Terminal
                        </Button>
                      ) : null}
                      <IconButton
                        id={`${rid}-restart`}
                        icon={isBusy ? Loader2 : RotateCw}
                        label={`Restart ${name}`}
                        disabled={isBusy}
                        onClick={() => void controlTask("rerun", projectPath, name)}
                      />
                      {run.running ? (
                        <IconButton
                          id={`${rid}-stop`}
                          icon={Square}
                          label={`Stop ${name}`}
                          disabled={isBusy}
                          className="hover:text-red-300"
                          onClick={() => void controlTask("stop", projectPath, name)}
                        />
                      ) : null}
                    </div>
                  </div>
                  {logsOpen && logLines.length ? (
                    <pre
                      id={`${rid}-logs`}
                      className="mt-2 max-h-40 overflow-auto rounded-md bg-zinc-900 p-2 font-mono text-[11px] leading-4 text-zinc-300 select-text"
                    >
                      {logLines.slice(-24).join("\n")}
                    </pre>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <p id={`${id}-runs-empty`} className="flex items-center gap-2 rounded-lg border border-zinc-800 px-3.5 py-3 text-xs text-zinc-400">
            <SquareTerminal id={`${id}-runs-empty-icon`} size={14} className="shrink-0 text-zinc-500" />
            No terminal tasks running or recently executed. Launch any saved project task below.
          </p>
        )}
      </Section>

      <Section id={`${id}-saved`} title="Saved project tasks" count={launcherProjects.length}>
        <div id={`${id}-saved-list`} className="space-y-2">
          {launcherProjects.map((place, index) => {
            const owner = projectKey(place.path);
            const ade = loaded[owner];
            const pid = `${id}-proj-${place.id}`;
            const open = expandedProjects[place.id] ?? (Boolean(selectedPlace) || index === 0);
            const tasks = (ade?.tasks ?? []).filter((t) => !needle || `${t.name} ${t.detail ?? ""} ${place.name}`.toLowerCase().includes(needle));
            return (
              <div id={pid} key={place.id} className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/25">
                <button
                  id={`${pid}-toggle`}
                  type="button"
                  aria-expanded={open}
                  onClick={() => {
                    const next = !open;
                    setExpandedProjects((cur) => ({ ...cur, [place.id]: next }));
                    if (next && !ade) void useTasks.getState().load(place.path);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-zinc-900/70 focus-visible:outline-1 focus-visible:outline-sky-500"
                >
                  <ChevronDown id={`${pid}-chevron`} size={13} className={cn("shrink-0 text-zinc-500 motion-safe:transition-transform", !open && "-rotate-90")} />
                  <FolderGit2 id={`${pid}-icon`} size={13} className="shrink-0 text-zinc-400" />
                  <span id={`${pid}-name`} className="min-w-0 flex-1 truncate font-medium text-zinc-200">{place.name || fileName(place.path)}</span>
                  <span id={`${pid}-count`} className="text-[11px] text-zinc-500 tabular-nums">
                    {ade ? `${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}` : "Load tasks"}
                  </span>
                </button>
                {open ? (
                  <div id={`${pid}-body`} className="border-t border-zinc-800/70 px-2 py-1.5">
                    {!ade ? (
                      <p id={`${pid}-loading`} className="px-2 py-1.5 text-xs text-zinc-500">Loading .ce-ade/tasks.yml…</p>
                    ) : tasks.length ? (
                      <div id={`${pid}-tasks`} className="grid grid-cols-1 gap-1 @2xl:grid-cols-2">
                        {tasks.map((task) => {
                          const runKey = `${owner}\n${task.name}`;
                          const live = runs[runKey]?.running;
                          const tid = `${pid}-task-${encodeURIComponent(task.name)}`;
                          return (
                            <div id={tid} key={task.name} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-zinc-900/70">
                              <SquareTerminal id={`${tid}-icon`} size={13} className={cn("shrink-0", live ? "text-sky-300" : "text-zinc-500")} />
                              <div id={`${tid}-info`} className="min-w-0 flex-1">
                                <p id={`${tid}-name`} className="truncate text-xs text-zinc-200">{task.name}</p>
                                {task.detail ? <p id={`${tid}-desc`} className="truncate text-[11px] text-zinc-500">{task.detail}</p> : null}
                              </div>
                              <Button
                                id={`${tid}-run`}
                                size="xs"
                                variant={live ? "secondary" : "ghost"}
                                disabled={busyKey === runKey}
                                onClick={() => void controlTask(live ? "rerun" : "run", place.path, task.name)}
                              >
                                {live ? <RotateCw id={`${tid}-run-icon`} size={11} /> : <Play id={`${tid}-run-icon`} size={11} />}
                                {live ? "Restart" : "Run"}
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p id={`${pid}-empty`} className="px-2 py-1.5 text-xs text-zinc-500">No saved tasks match.</p>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </Section>
    </div>
  );
}
