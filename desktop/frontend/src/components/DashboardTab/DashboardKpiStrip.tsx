import { Activity, ChartColumn, GitBranch, Inbox } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { readChatStats } from "../../lib/chat-stats";
import { cn } from "../../lib/cn";
import { projectOwner } from "../../lib/paths";
import { stateEntries } from "../../lib/workspace-state";
import { useClock } from "./clock";
import { cardWaiting, gitChangeTotal } from "./dashboard-cards";
import { clearFilters, type DashboardFilter } from "./dashboard-filter";
import { useDashboardState } from "./dashboard-state";
import { writeDashboardView } from "./dashboard-view";
import { buildInsights, statChats } from "./insights";
import type { Dashboard } from "./useDashboard";

type Props = {
  id: string;
  data: Dashboard;
  projectId: string | null;
  filter: DashboardFilter;
  activeRuns: number;
  compact: boolean;
};

export function DashboardKpiStrip({ id, data, projectId, filter, activeRuns, compact }: Props) {
  const [statsVersion, setStatsVersion] = useState(0);
  useEffect(() => {
    const saved = () => setStatsVersion((v) => v + 1);
    window.addEventListener("ce-ade:chat-stats-saved", saved);
    return () => window.removeEventListener("ce-ade:chat-stats-saved", saved);
  }, []);
  const day = new Date(useClock(60_000)).toDateString();

  const week = useMemo(() => {
    const owners = data.places.map(({ id: pid, name, path }) => ({ id: pid, name, owner: projectOwner(path) }));
    const chats = statChats(stateEntries("chat-stats:"), owners, readChatStats);
    const scoped = projectId ? chats.filter((c) => c.projectId === projectId) : chats;
    return buildInsights(scoped, 7, "turns", new Date());
  }, [data.places, projectId, statsVersion, day]);

  const metrics = useMemo(() => {
    const scopedCards = projectId ? data.cards.filter((c) => c.projectId === projectId) : data.cards;
    const scopedReviews = projectId ? data.reviews.filter((r) => r.chat.projectId === projectId) : data.reviews;
    const scopedProjects = projectId ? data.projects.filter((p) => p.id === projectId) : data.projects;

    const readyNonReview = scopedCards.filter((c) => !c.approval && !c.question && (cardWaiting(c) || c.kind === "failure")).length;
    const needsYou = scopedReviews.length + readyNonReview;
    const runningChats = scopedCards.filter((c) => c.kind === "running" && !c.approval && !c.question).length;
    const dirtyRepos = scopedProjects.filter((p) => p.git?.dirty);
    const changedFiles = dirtyRepos.reduce((sum, p) => sum + gitChangeTotal(p.git), 0);
    const completionRate = week.totals.turns ? Math.round((week.totals.done / week.totals.turns) * 100) : null;

    return {
      needsYou,
      waitingRequests: scopedReviews.length,
      readyNonReview,
      runningChats,
      dirtyRepoCount: dirtyRepos.length,
      changedFiles,
      weekTurns: week.totals.turns,
      completionRate,
    };
  }, [data.cards, data.projects, data.reviews, projectId, week.totals]);

  const totalActive = metrics.runningChats + activeRuns;
  const tileClass = cn(
    "group flex min-w-0 flex-col rounded-lg border border-zinc-800 bg-zinc-900/35 text-left transition-colors hover:border-zinc-700 hover:bg-zinc-900/70 focus-visible:outline-1 focus-visible:outline-sky-500",
    compact ? "px-3 py-2" : "px-3.5 py-2.5",
  );

  return (
    <div id={id} role="region" aria-label="Workspace summary" className="grid grid-cols-2 gap-2 @3xl:grid-cols-4">
      <button
        id={`${id}-attention`}
        type="button"
        aria-pressed={filter === "attention"}
        onClick={() => useDashboardState.setState({ filter: filter === "attention" ? "all" : "attention" })}
        className={cn(tileClass, filter === "attention" && "border-amber-500/50 bg-amber-500/5")}
      >
        <span id={`${id}-attention-head`} className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span id={`${id}-attention-label`} className="truncate">Needs you</span>
          <Inbox id={`${id}-attention-icon`} size={13} className={cn("shrink-0", metrics.needsYou ? "text-amber-300" : "text-zinc-500")} />
        </span>
        <span id={`${id}-attention-value`} className={cn("mt-1 text-lg font-medium tabular-nums", metrics.needsYou ? "text-amber-200" : "text-zinc-100")}>
          {metrics.needsYou}
        </span>
        <span id={`${id}-attention-sub`} className="truncate text-[11px] text-zinc-400">
          {metrics.waitingRequests
            ? `${metrics.waitingRequests} waiting${metrics.readyNonReview ? ` · ${metrics.readyNonReview} ready` : ""}`
            : metrics.readyNonReview ? `${metrics.readyNonReview} ready to check` : "All caught up"}
        </span>
      </button>

      <button
        id={`${id}-active`}
        type="button"
        onClick={() => {
          if (activeRuns > 0 && metrics.runningChats === 0) writeDashboardView({ view: "runs" });
          else if (activeRuns > 0) writeDashboardView({ view: "runs" });
          else document.getElementById("dashboard-overview-running-title")?.focus();
        }}
        className={tileClass}
      >
        <span id={`${id}-active-head`} className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span id={`${id}-active-label`} className="truncate">Active work</span>
          <Activity id={`${id}-active-icon`} size={13} className={cn("shrink-0", totalActive ? "text-sky-300" : "text-zinc-500")} />
        </span>
        <span id={`${id}-active-value`} className={cn("mt-1 text-lg font-medium tabular-nums", totalActive ? "text-sky-200" : "text-zinc-100")}>
          {totalActive}
        </span>
        <span id={`${id}-active-sub`} className="truncate text-[11px] text-zinc-400">
          {totalActive
            ? [
              metrics.runningChats ? `${metrics.runningChats} ${metrics.runningChats === 1 ? "chat" : "chats"}` : "",
              activeRuns ? `${activeRuns} ${activeRuns === 1 ? "run/task" : "runs & tasks"}` : "",
            ].filter(Boolean).join(" · ")
            : "Idle across projects"}
        </span>
      </button>

      <button
        id={`${id}-dirty`}
        type="button"
        aria-pressed={filter === "edited"}
        onClick={() => useDashboardState.setState({ filter: filter === "edited" ? "all" : "edited" })}
        className={cn(tileClass, filter === "edited" && "border-sky-500/50 bg-sky-500/5")}
      >
        <span id={`${id}-dirty-head`} className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span id={`${id}-dirty-label`} className="truncate">Dirty repos</span>
          <GitBranch id={`${id}-dirty-icon`} size={13} className={cn("shrink-0", metrics.dirtyRepoCount ? "text-amber-300" : "text-zinc-500")} />
        </span>
        <span id={`${id}-dirty-value`} className="mt-1 text-lg font-medium text-zinc-100 tabular-nums">
          {metrics.dirtyRepoCount}
        </span>
        <span id={`${id}-dirty-sub`} className="truncate text-[11px] text-zinc-400">
          {metrics.dirtyRepoCount
            ? `${metrics.changedFiles.toLocaleString()} uncommitted ${metrics.changedFiles === 1 ? "file" : "files"}`
            : "Working trees clean"}
        </span>
      </button>

      <button
        id={`${id}-pulse`}
        type="button"
        onClick={() => {
          if (filter !== "all") useDashboardState.setState({ ...clearFilters, projectId });
          writeDashboardView({ view: "insights" });
        }}
        className={tileClass}
      >
        <span id={`${id}-pulse-head`} className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span id={`${id}-pulse-label`} className="truncate">7-day pulse</span>
          <ChartColumn id={`${id}-pulse-icon`} size={13} className="shrink-0 text-zinc-400 group-hover:text-zinc-200" />
        </span>
        <span id={`${id}-pulse-value`} className="mt-1 text-lg font-medium text-zinc-100 tabular-nums">
          {metrics.weekTurns.toLocaleString()}
          <span id={`${id}-pulse-unit`} className="ml-1 text-xs font-normal text-zinc-400">{metrics.weekTurns === 1 ? "turn" : "turns"}</span>
        </span>
        <span id={`${id}-pulse-sub`} className="truncate text-[11px] text-zinc-400">
          {metrics.completionRate !== null ? `${metrics.completionRate}% completed · View insights` : "No turns in last 7 days"}
        </span>
      </button>
    </div>
  );
}
