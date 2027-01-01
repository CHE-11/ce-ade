import { ArrowUpRight, CheckCircle2, ChevronDown, CircleSlash, Loader2, Network, Pause, Play, Square, Users } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/cn";
import { swarmControl } from "../../lib/git-client";
import { fileName, sameProject } from "../../lib/paths";
import { useRuns, type Run } from "../../lib/stores/swarm";
import { toastError } from "../../lib/stores/toasts";
import { messageOf } from "../../lib/tree";
import { Button } from "../Button";
import { useClock } from "./clock";
import { ProviderIcon, Section } from "./DashboardParts";
import { elapsedLabel } from "./review-queue";
import type { Dashboard } from "./useDashboard";

type Props = {
  id: string;
  data: Dashboard;
  projectId: string | null;
  query: string;
};

function isActiveSwarm(run: Run) {
  return !run.ended && !/^(done|finished|complete|cancelled|failed|interrupted)/i.test(run.phase);
}

function workerDot(state: string) {
  if (state === "running") return "bg-sky-400";
  if (state === "done" || state === "completed") return "bg-emerald-400";
  if (state === "failed" || state === "error") return "bg-red-400";
  if (state === "paused" || state === "waiting") return "bg-amber-400";
  return "bg-zinc-600";
}

function SwarmCard({ id, run, data, now }: { id: string; run: Run; data: Dashboard; now: number }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [showTimeline, setShowTimeline] = useState(false);
  const active = isActiveSwarm(run);
  const paused = /pause/i.test(run.phase);
  const place = run.project ? data.places.find((p) => sameProject(p.path, run.project!)) : undefined;
  const projectName = place?.name || (run.project ? fileName(run.project) : "Workspace");
  const doneWorkers = run.workers.filter((w) => w.state === "done" || w.state === "completed").length;
  const totalCost = Object.values(run.costs ?? {}).reduce((sum, item) => sum + (item?.amount ?? 0), 0);
  const elapsed = (run.ended ?? now) - run.started;

  const act = async (kind: "pause" | "resume" | "finish" | "cancel") => {
    if (busy) return;
    setBusy(kind);
    try {
      await swarmControl(run.turnId, { kind, revision: run.revision });
    } catch (caught) {
      toastError(messageOf(caught), "Swarm action failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <article id={id} className="rounded-lg border border-zinc-800 bg-zinc-900/35 p-3.5">
      <header id={`${id}-header`} className="flex flex-wrap items-center gap-2">
        <ProviderIcon id={`${id}-provider`} agent={run.provider} className="size-4" />
        <div id={`${id}-meta`} className="min-w-0 flex-1">
          <div id={`${id}-title-row`} className="flex flex-wrap items-center gap-2">
            <h3 id={`${id}-title`} className="truncate text-[13px] font-medium text-zinc-100">{projectName}</h3>
            <span
              id={`${id}-phase`}
              className={cn(
                "rounded px-1.5 py-0.5 text-[10px] font-medium",
                active ? (paused ? "bg-amber-500/15 text-amber-300" : "bg-sky-500/15 text-sky-300") : "bg-zinc-800 text-zinc-400",
              )}
            >
              {run.phase}
            </span>
            <span id={`${id}-preset`} className="text-[11px] text-zinc-400">{run.preset}</span>
            <span id={`${id}-workers-count`} className="flex items-center gap-1 text-[11px] text-zinc-400 tabular-nums">
              <Users id={`${id}-workers-icon`} size={11} />
              {doneWorkers}/{run.workers.length}
            </span>
          </div>
          {run.note ? <p id={`${id}-note`} className="mt-0.5 truncate text-xs text-zinc-400">{run.note}</p> : null}
        </div>
        <div id={`${id}-controls`} className="flex flex-wrap items-center gap-1.5">
          <time id={`${id}-elapsed`} className="text-xs text-zinc-400 tabular-nums">{elapsedLabel(elapsed)}</time>
          {active ? (
            <>
              <Button
                id={`${id}-${paused ? "resume" : "pause"}`}
                size="xs"
                variant="secondary"
                disabled={busy !== null}
                onClick={() => void act(paused ? "resume" : "pause")}
              >
                {busy === "pause" || busy === "resume"
                  ? <Loader2 id={`${id}-pause-busy`} size={12} className="motion-safe:animate-spin" />
                  : paused ? <Play id={`${id}-resume-icon`} size={12} /> : <Pause id={`${id}-pause-icon`} size={12} />}
                {paused ? "Resume" : "Pause"}
              </Button>
              <Button id={`${id}-finish`} size="xs" variant="ghost" disabled={busy !== null} onClick={() => void act("finish")}>
                <CheckCircle2 id={`${id}-finish-icon`} size={12} /> Finish
              </Button>
              <Button id={`${id}-cancel`} size="xs" variant="ghost" disabled={busy !== null} className="hover:text-red-300" onClick={() => void act("cancel")}>
                <Square id={`${id}-cancel-icon`} size={11} /> Cancel
              </Button>
            </>
          ) : null}
          {place ? (
            <Button id={`${id}-open`} size="xs" variant="ghost" onClick={() => void data.openProject(place.id)}>
              <ArrowUpRight id={`${id}-open-icon`} size={12} /> Open
            </Button>
          ) : null}
        </div>
      </header>

      {run.budget > 0 ? (
        <div id={`${id}-budget`} className="mt-2.5 flex items-center gap-2 text-[11px] text-zinc-400">
          <span id={`${id}-budget-label`}>Budget</span>
          <div id={`${id}-budget-track`} aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-800">
            <div
              id={`${id}-budget-fill`}
              className={cn("h-full rounded-full", run.exhausted ? "bg-red-400" : "bg-sky-400")}
              style={{ width: `${Math.min(100, Math.round((totalCost / run.budget) * 100))}%` }}
            />
          </div>
          <span id={`${id}-budget-value`} className="tabular-nums">${totalCost.toFixed(2)} / ${run.budget.toFixed(2)}</span>
        </div>
      ) : null}

      {run.workers.length ? (
        <div id={`${id}-workers`} className="mt-3 grid grid-cols-1 gap-1.5 @xl:grid-cols-2 @4xl:grid-cols-3">
          {run.workers.map((worker, index) => {
            const wid = `${id}-worker-${index}`;
            const model = (worker.reportedModel || worker.model || "").split("/").at(-1);
            const target = worker.task.file || worker.task.files?.[0] || worker.branch?.name || "";
            return (
              <div id={wid} key={worker.id || index} className="flex items-start gap-2 rounded-md border border-zinc-800/80 bg-zinc-950/60 px-2.5 py-2 text-xs">
                <span id={`${wid}-dot`} className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", workerDot(worker.state))} />
                <div id={`${wid}-info`} className="min-w-0 flex-1">
                  <div id={`${wid}-head`} className="flex items-center gap-1.5">
                    <span id={`${wid}-role`} className="truncate font-medium text-zinc-200">{worker.task.role || `Worker ${index + 1}`}</span>
                    <span id={`${wid}-state`} className="ml-auto shrink-0 text-[10px] text-zinc-400">{worker.state}</span>
                  </div>
                  {worker.task.goal ? <p id={`${wid}-goal`} className="mt-0.5 truncate text-[11px] text-zinc-400" title={worker.task.goal}>{worker.task.goal}</p> : null}
                  {target || model ? (
                    <p id={`${wid}-sub`} className="mt-0.5 flex items-center gap-1.5 truncate font-mono text-[10px] text-zinc-500">
                      {target ? <span id={`${wid}-target`} className="truncate">{fileName(target)}</span> : null}
                      {model ? <span id={`${wid}-model`} className="ml-auto shrink-0 font-sans text-zinc-500">{model}</span> : null}
                    </p>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {run.timeline.length ? (
        <div id={`${id}-timeline-wrap`} className="mt-2.5 border-t border-zinc-800/70 pt-2">
          <button
            id={`${id}-timeline-toggle`}
            type="button"
            aria-expanded={showTimeline}
            onClick={() => setShowTimeline(!showTimeline)}
            className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200 focus-visible:outline-1 focus-visible:outline-sky-500"
          >
            <ChevronDown id={`${id}-timeline-chevron`} size={12} className={cn("motion-safe:transition-transform", showTimeline && "rotate-180")} />
            Timeline ({run.timeline.length})
          </button>
          {showTimeline ? (
            <ol id={`${id}-timeline`} className="mt-1.5 max-h-36 space-y-0.5 overflow-auto rounded bg-zinc-950 p-2 font-mono text-[11px] text-zinc-400 select-text">
              {run.timeline.slice(-20).map((entry, idx) => (
                <li id={`${id}-timeline-${idx}`} key={idx} className="truncate" title={entry}>{entry}</li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function SwarmMonitorCard({ id, data, projectId, query }: Props) {
  const runsMap = useRuns();
  const now = useClock(1000);
  const needle = query.trim().toLowerCase();
  const selectedPlace = projectId ? data.places.find((p) => p.id === projectId) : undefined;

  const runs = Object.values(runsMap)
    .filter((run) => {
      if (selectedPlace && run.project && !sameProject(selectedPlace.path, run.project)) return false;
      if (selectedPlace && !run.project) return false;
      if (!needle) return true;
      const hay = [
        run.phase,
        run.note,
        run.provider,
        run.preset,
        run.project,
        ...run.workers.map((w) => `${w.task.role} ${w.task.goal} ${w.state}`),
      ].join(" ").toLowerCase();
      return hay.includes(needle);
    })
    .sort((a, b) => Number(isActiveSwarm(b)) - Number(isActiveSwarm(a)) || b.started - a.started);

  const activeCount = runs.filter(isActiveSwarm).length;

  return (
    <Section
      id={id}
      title="Swarms"
      count={runs.length}
      action={activeCount ? <span id={`${id}-active-pill`} className="text-[11px] text-sky-300 tabular-nums">{activeCount} active</span> : null}
    >
      {runs.length ? (
        <div id={`${id}-list`} className="space-y-2.5">
          {runs.map((run) => (
            <SwarmCard id={`${id}-${encodeURIComponent(run.turnId)}`} key={run.turnId} run={run} data={data} now={now} />
          ))}
        </div>
      ) : (
        <p id={`${id}-empty`} className="flex items-center gap-2 rounded-lg border border-zinc-800 px-3.5 py-3 text-xs text-zinc-400">
          <Network id={`${id}-empty-icon`} size={14} className="shrink-0 text-zinc-500" />
          No Swarm runs in this session. Start a Swarm from Agent to track workers, branches, and budgets here.
        </p>
      )}
      {runs.length > 0 && activeCount === 0 ? (
        <p id={`${id}-idle-note`} className="mt-1.5 flex items-center gap-1.5 text-[11px] text-zinc-500">
          <CircleSlash id={`${id}-idle-icon`} size={11} /> All recorded Swarms have finished.
        </p>
      ) : null}
    </Section>
  );
}
