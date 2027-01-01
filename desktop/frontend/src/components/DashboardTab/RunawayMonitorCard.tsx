import { ArrowUpRight, Flame, Loader2, Pause, Play, Square, TriangleAlert } from "lucide-react";
import { useEffect } from "react";
import { cn } from "../../lib/cn";
import { fileName, sameProject } from "../../lib/paths";
import { useLayout } from "../../lib/stores/layout";
import { connectRunaway, useRunaway } from "../../lib/stores/runaway";
import { Button } from "../Button";
import { ProviderIcon, Section } from "./DashboardParts";
import { elapsedLabel } from "./review-queue";
import type { Dashboard } from "./useDashboard";

type Props = {
  id: string;
  data: Dashboard;
  projectId: string | null;
  query: string;
  onShowAgent: () => void;
};

export function RunawayMonitorCard({ id, data, projectId, query, onShowAgent }: Props) {
  const run = useRunaway((state) => state.run);
  const busy = useRunaway((state) => state.busy);
  const error = useRunaway((state) => state.error);

  useEffect(() => {
    connectRunaway();
  }, []);

  const openRunawayPanel = () => {
    useLayout.getState().showTool("runaway");
    onShowAgent();
  };

  const selectedPlace = projectId ? data.places.find((p) => p.id === projectId) : undefined;
  const needle = query.trim().toLowerCase();

  const visibleTasks = (run?.tasks ?? []).filter((task) => {
    if (selectedPlace && task.path && !sameProject(selectedPlace.path, task.path)) return false;
    if (!needle) return true;
    return `${task.title} ${task.goal} ${task.state} ${task.agent} ${task.path}`.toLowerCase().includes(needle);
  });

  const active = Boolean(run && !/^(idle|done|stopped|finished|cancelled|failed)/i.test(run.phase));
  const paused = Boolean(run && /pause/i.test(run.phase));
  const doneCount = (run?.tasks ?? []).filter((t) => /^(done|completed|passed)/i.test(t.state)).length;
  const totalCount = run?.tasks.length ?? 0;
  const pct = totalCount ? Math.round((doneCount / totalCount) * 100) : 0;

  return (
    <Section
      id={id}
      title="Runaway mode"
      count={run ? totalCount : undefined}
      action={
        <Button id={`${id}-open-panel`} size="xs" variant="ghost" onClick={openRunawayPanel}>
          <ArrowUpRight id={`${id}-open-panel-icon`} size={12} /> Open panel
        </Button>
      }
    >
      {error ? (
        <p id={`${id}-error`} role="alert" className="mb-2 flex items-center gap-1.5 text-xs text-red-300">
          <TriangleAlert id={`${id}-error-icon`} size={13} className="shrink-0" /> {error}
        </p>
      ) : null}

      {run ? (
        <article id={`${id}-card`} className="rounded-lg border border-zinc-800 bg-zinc-900/35 p-3.5">
          <header id={`${id}-header`} className="flex flex-wrap items-center gap-2">
            <Flame id={`${id}-flame`} size={15} className={cn("shrink-0", active ? "text-amber-300" : "text-zinc-500")} />
            <div id={`${id}-meta`} className="min-w-0 flex-1">
              <div id={`${id}-phase-row`} className="flex flex-wrap items-center gap-2">
                <span
                  id={`${id}-phase`}
                  className={cn(
                    "rounded px-1.5 py-0.5 text-[10px] font-medium",
                    active ? (paused ? "bg-amber-500/15 text-amber-300" : "bg-sky-500/15 text-sky-300") : "bg-zinc-800 text-zinc-400",
                  )}
                >
                  {run.phase}
                </span>
                <span id={`${id}-progress-text`} className="text-xs text-zinc-300 tabular-nums">
                  {doneCount}/{totalCount} tasks ({pct}%)
                </span>
                <span id={`${id}-elapsed`} className="text-[11px] text-zinc-400 tabular-nums">
                  Elapsed {elapsedLabel(run.elapsed * 1000)}
                </span>
                {run.remaining !== null ? (
                  <span id={`${id}-remaining`} className="text-[11px] text-zinc-400 tabular-nums">
                    · {elapsedLabel(run.remaining * 1000)} left
                  </span>
                ) : null}
                {run.requests.length ? (
                  <span id={`${id}-requests`} className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300 tabular-nums">
                    {run.requests.length} pending {run.requests.length === 1 ? "request" : "requests"}
                  </span>
                ) : null}
              </div>
              {run.note ? <p id={`${id}-note`} className="mt-0.5 truncate text-xs text-zinc-400">{run.note}</p> : null}
            </div>
            <div id={`${id}-controls`} className="flex items-center gap-1.5">
              {active ? (
                <>
                  <Button
                    id={`${id}-${paused ? "resume" : "pause"}`}
                    size="xs"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void useRunaway.getState().command(paused ? "resume" : "pause")}
                  >
                    {busy ? <Loader2 id={`${id}-busy`} size={12} className="motion-safe:animate-spin" />
                      : paused ? <Play id={`${id}-resume-icon`} size={12} /> : <Pause id={`${id}-pause-icon`} size={12} />}
                    {paused ? "Resume" : "Pause"}
                  </Button>
                  <Button
                    id={`${id}-stop`}
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    className="hover:text-red-300"
                    onClick={() => void useRunaway.getState().command("stop")}
                  >
                    <Square id={`${id}-stop-icon`} size={11} /> Stop
                  </Button>
                </>
              ) : null}
            </div>
          </header>

          {totalCount > 0 ? (
            <div id={`${id}-bar`} aria-hidden className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-zinc-800">
              <div id={`${id}-bar-fill`} className="h-full rounded-full bg-sky-400" style={{ width: `${pct}%` }} />
            </div>
          ) : null}

          {visibleTasks.length ? (
            <div id={`${id}-tasks`} className="mt-3 divide-y divide-zinc-800/70 overflow-hidden rounded-md border border-zinc-800/80">
              {visibleTasks.slice(0, 8).map((task) => {
                const tid = `${id}-task-${encodeURIComponent(task.id)}`;
                return (
                  <div id={tid} key={task.id} className="flex items-center gap-2 bg-zinc-950/50 px-2.5 py-2 text-xs">
                    {task.agent ? <ProviderIcon id={`${tid}-agent`} agent={task.agent} className="size-3.5" /> : null}
                    <div id={`${tid}-body`} className="min-w-0 flex-1">
                      <p id={`${tid}-title`} className="truncate text-zinc-200" title={task.title}>{task.title || task.goal}</p>
                      <p id={`${tid}-meta`} className="truncate text-[11px] text-zinc-500">
                        {task.path ? fileName(task.path) : "Workspace"}
                        {task.selection?.model ? ` · ${task.selection.model.split("/").at(-1)}` : ""}
                        {task.attempts > 1 ? ` · attempt ${task.attempts}` : ""}
                      </p>
                    </div>
                    <span
                      id={`${tid}-state`}
                      className={cn(
                        "shrink-0 rounded px-1.5 py-0.5 text-[10px]",
                        /run|active|work/i.test(task.state) ? "bg-sky-500/15 text-sky-300"
                          : /done|pass|complete/i.test(task.state) ? "bg-emerald-500/15 text-emerald-300"
                            : /fail|error/i.test(task.state) ? "bg-red-500/15 text-red-300" : "bg-zinc-800 text-zinc-400",
                      )}
                    >
                      {task.state}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}
        </article>
      ) : (
        <p id={`${id}-empty`} className="flex items-center gap-2 rounded-lg border border-zinc-800 px-3.5 py-3 text-xs text-zinc-400">
          <Flame id={`${id}-empty-icon`} size={14} className="shrink-0 text-zinc-500" />
          No active Runaway session. Configure autonomous multi-goal runs in the Runaway panel.
        </p>
      )}
    </Section>
  );
}
