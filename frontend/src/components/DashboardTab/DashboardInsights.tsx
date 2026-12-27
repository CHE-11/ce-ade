import { ArrowUpRight, ChartNoAxesColumn, ChevronDown, Gauge } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { formatCost, formatDuration, formatTokens, readChatStats } from "../../lib/chat-stats";
import { cn } from "../../lib/cn";
import { projectOwner } from "../../lib/paths";
import { supported } from "../../lib/provider-usage";
import { usageStore } from "../../lib/provider-usage-store";
import { reportedTokens } from "../../lib/local-provider-usage";
import { stateEntries } from "../../lib/workspace-state";
import { useChatProviders } from "../Agent/useChatProviders";
import { useLocalTurns } from "../Panels/AIUsagePanel/LocalUsageView";
import { ProviderUsageRow } from "../Panels/AIUsagePanel/ProviderUsageRow";
import { useClock } from "./clock";
import { writeDashboardView, type DashboardView } from "./dashboard-view";
import { ChartLegend, HourHeatmap, MiniColumns, providerColor, providerOrder, RankedBars, StackedColumns } from "./DashboardCharts";
import { ProviderIcon, Section, Segmented, TextButton } from "./DashboardParts";
import { axisTicks, buildInsights, changeLabel, costValue, PERIODS, statChats, type Measure, type Period, type Totals } from "./insights";
import type { Dashboard } from "./useDashboard";

function useStats(places: Dashboard["places"], projectId: string | null, period: Period, measure: Measure) {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const saved = () => setVersion((value) => value + 1);
    window.addEventListener("ce-ade:chat-stats-saved", saved);
    return () => window.removeEventListener("ce-ade:chat-stats-saved", saved);
  }, []);
  const day = new Date(useClock(60_000)).toDateString();
  const chats = useMemo(() => {
    const owners = places.map(({ id, name, path }) => ({ id, name, owner: projectOwner(path) }));
    return statChats(stateEntries("chat-stats:"), owners, readChatStats);
  }, [places, version]);
  const stats = useMemo(() => buildInsights(projectId ? chats.filter((chat) => chat.projectId === projectId) : chats,
    period, measure, new Date()), [chats, projectId, period, measure, day]);
  return stats;
}

const number = (value: number) => value.toLocaleString();
const metrics = [
  { id: "turns", label: "Turns" }, { id: "time", label: "Agent time" },
  { id: "tokens", label: "Tokens" }, { id: "cost", label: "Cost" },
] as const;

function measureOf(totals: Totals, measure: Measure) {
  if (measure === "time") return totals.durationMs;
  if (measure === "tokens" && !totals.tokenTurns || measure === "cost" && !totals.costTurns) return null;
  return totals[measure];
}

function coverage(totals: Totals, measure: Measure) {
  return measure === "cost" ? totals.costTurns : measure === "tokens" ? totals.tokenTurns : totals.turns;
}

function Outcomes({ id, totals }: { id: string; totals: Totals }) {
  return (
    <p id={id} className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-zinc-400 tabular-nums">
      <span id={id + "-done"}>{number(totals.done)} completed</span>
      <span id={id + "-failed"} className={totals.failed ? "text-red-300" : undefined}>{number(totals.failed)} failed</span>
      <span id={id + "-stopped"}>{number(totals.stopped)} stopped</span>
    </p>
  );
}

type Props = { id: string; data: Dashboard; projectId: string | null };

export function WeekActivity({ id, data, projectId }: Props) {
  const { totals, series, days } = useStats(data.places, projectId, 7, "turns");
  const values = days.map((_, index) => series.reduce((sum, row) => sum + row.values[index], 0));
  return (
    <Section id={id} title="Last 7 days" action={
      <TextButton id={id + "-open"} className="flex items-center gap-1" onClick={() => writeDashboardView({ view: "insights" })}>
        Insights <ArrowUpRight id={id + "-icon"} size={13} />
      </TextButton>
    }>
      {totals.turns ? (
        <>
          <div id={id + "-summary"} className="mb-3 flex items-center gap-4">
            <div id={id + "-total"} className="shrink-0">
              <p id={id + "-count"} className="text-[20px] font-medium text-zinc-100 tabular-nums">{number(totals.turns)} <span id={id + "-unit"} className="text-xs font-normal text-zinc-400">{totals.turns === 1 ? "turn" : "turns"}</span></p>
              <p id={id + "-time"} className="text-[11px] text-zinc-400">{formatDuration(totals.durationMs)}</p>
            </div>
            <div id={id + "-trend"} className="min-w-0 flex-1">
              <MiniColumns id={id + "-days"} label={`Daily turns, oldest first. ${values.join(", ")}`} days={days} values={values} />
            </div>
          </div>
          <Outcomes id={id + "-outcomes"} totals={totals} />
        </>
      ) : <p id={id + "-empty"} className="text-xs text-zinc-400">No finished turns recorded in the last 7 days.</p>}
    </Section>
  );
}

/** Subscribe to the same account readings as AI Usage only when the user expands this section. */
function ProviderLimits({ id }: { id: string }) {
  const { agents, labelOf } = useChatProviders();
  const names = agents.filter((name) => supported.has(name));
  const membership = JSON.stringify([...names].sort());
  const readings = useSyncExternalStore(usageStore.subscribe, usageStore.snapshot);
  const [awake, setAwake] = useState(!document.hidden);
  const now = useClock(15_000);
  useEffect(() => {
    const change = () => setAwake(!document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  useEffect(() => awake ? usageStore.watch(JSON.parse(membership)) : undefined, [membership, awake]);
  const today = new Date(now).setHours(0, 0, 0, 0);
  const providers = useMemo<string[]>(() => JSON.parse(membership), [membership]);
  const week = useLocalTurns(providers, "Last 7 days", String(today), awake);
  return (
    <div id={id} className="grid min-w-0 grid-cols-1 gap-x-6 text-xs text-zinc-300 @2xl:grid-cols-2 @5xl:grid-cols-3">
      {names.map((name) => {
        const turns = week?.get(name) ?? [];
        return <ProviderUsageRow id={id + "-" + name} key={name} name={name} label={labelOf(name)} turns={turns.length}
          weekTokens={reportedTokens(turns)} localTokens={reportedTokens(turns.filter((turn) => turn.startedAt >= today))} reading={readings.get(name)}
          now={now} remaining refresh={() => usageStore.refresh(name)} />;
      })}
      {!names.length ? <p id={id + "-empty"}>No enabled providers report account limits.</p> : null}
    </div>
  );
}

export function DashboardInsights({ id, data, projectId, settings }: Props & { settings: DashboardView }) {
  const { period, measure, showLimits } = settings;
  const stats = useStats(data.places, projectId, period, measure);
  const { totals, previous, days, currency } = stats;
  const series = stats.series.map(({ agent, values }) => ({
    id: encodeURIComponent(agent), label: data.labelOf(agent), color: providerColor(agent), values, order: providerOrder(agent),
  })).sort((a, b) => a.order - b.order);
  const format = (value: number, unit: Measure = measure) => unit === "time" ? formatDuration(value) : unit === "cost"
    ? formatCost(costValue(value, currency)) : unit === "tokens" ? formatTokens(value) : number(value);
  const highest = Math.max(...days.map((_, index) => series.reduce((sum, row) => sum + row.values[index], 0)));
  const label = metrics.find((metric) => metric.id === measure)!.label;
  const view = (key: string) => id + "-" + key;
  return (
    <div id={id} className="space-y-6">
      <header id={view("header")} className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={view("title")} className="text-base font-medium text-zinc-100">Agent activity</h2>
        <Segmented id={view("period")} label="Reporting period" value={period}
          options={PERIODS.map((value) => ({ value, label: value + " days" }))}
          onChange={(period) => writeDashboardView({ period })} />
      </header>
      {totals.turns ? (
        <>
          <div id={view("metrics")} role="group" aria-label="Chart metric" className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
            {metrics.map(({ id: key, label }) => {
              const value = measureOf(totals, key);
              const reports = coverage(totals, key);
              const change = previous && value !== null && reports === totals.turns && coverage(previous, key) === previous.turns
                ? changeLabel(value, measureOf(previous, key) ?? undefined) : "";
              return (
                <button id={view(key)} key={key} type="button" aria-pressed={measure === key} onClick={() => writeDashboardView({ measure: key })}
                  className="min-w-0 rounded-lg border border-zinc-800 px-3 py-2.5 text-left hover:bg-zinc-900 focus-visible:outline-1 focus-visible:outline-sky-500 aria-pressed:border-sky-500/60 aria-pressed:bg-sky-500/5">
                  <span id={view(key + "-label")} className="block text-xs text-zinc-400">{label}{key === "cost" && reports ? " · " + currency : ""}</span>
                  <span id={view(key + "-value")} className="mt-0.5 block text-lg font-medium text-zinc-100 tabular-nums [overflow-wrap:anywhere]">{value === null ? "—" : format(value, key)}</span>
                  <span id={view(key + "-detail")} className="block text-[11px] text-zinc-400">
                    {value === null ? "Not reported" : reports !== totals.turns ? `Reported for ${reports} of ${totals.turns} turns`
                      : change ? `${change} vs prior ${period} days` : `Last ${period} days`}
                  </span>
                </button>
              );
            })}
          </div>
          <Section id={view("daily")} title={label + " by provider"}>
            {series.length ? (
              <>
                <StackedColumns key={period} id={view("chart")} label={label} days={days} series={series} ticks={axisTicks(highest, measure)} format={format} className="mt-5 mr-5" />
                <ChartLegend id={view("legend")} series={series} format={format} />
              </>
            ) : <p id={view("missing")} className="py-4 text-xs text-zinc-400">No provider reported {label.toLowerCase()} in this period. Select a different metric above.</p>}
          </Section>
          <div id={view("summary")} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-zinc-800 py-3 text-xs text-zinc-400">
            <Outcomes id={view("outcomes")} totals={totals} />
            <span id={view("tools")}>{number(totals.toolCalls)} tool calls</span>
            <span id={view("approvals")}>{number(totals.approvals)} approval requests</span>
          </div>
          <div id={view("breakdowns")} className="grid min-w-0 grid-cols-1 gap-6 @3xl:grid-cols-2 @3xl:gap-x-10">
            <Section id={view("projects")} title={label + " by project"}>
              <RankedBars id={view("project-bars")} rows={stats.projects} format={format} empty="No data for this metric." />
            </Section>
            <Section id={view("models")} title={label + " by model"}>
              <RankedBars id={view("model-bars")} rows={stats.models} format={format} empty="No data for this metric." />
            </Section>
            <Section id={view("hours")} title="Turn starts by local time">
              <HourHeatmap id={view("heatmap")} hours={stats.hours} />
            </Section>
            <Section id={view("kinds")} title="Tool calls">
              <RankedBars id={view("tool-bars")} rows={stats.tools} format={number} empty="No tool calls recorded." />
            </Section>
          </div>
          <Section id={view("chats")} title={label + " by chat"}>
            <RankedBars id={view("chat-bars")} rows={stats.chats} format={format} empty="No data for this metric."
              icon={(row) => <ProviderIcon id={view("chat-" + encodeURIComponent(row.id))} agent={row.agent} />} />
          </Section>
        </>
      ) : (
        <p id={view("empty")} className="flex items-center gap-2 rounded-lg border border-zinc-800 p-4 text-[13px] text-zinc-400">
          <ChartNoAxesColumn id={view("empty-icon")} size={16} /> No finished turns in this period. Try a longer period or another project.
        </p>
      )}
      <p id={view("note")} className="text-xs text-zinc-400">Based on up to 200 saved turns per chat. Times can overlap. Token and cost totals include reported values only{totals.costTurns ? `, with costs in ${currency}` : ""}.</p>
      <div id={view("accounts")} className="border-t border-zinc-800 pt-3">
        <button id={view("limits-toggle")} type="button" aria-expanded={showLimits}
          title="Read remaining account limits using the enabled provider CLIs"
          onClick={() => writeDashboardView({ showLimits: !showLimits })}
          className="flex w-full items-center gap-2 rounded py-1 text-[13px] font-medium text-zinc-200 hover:text-zinc-50 focus-visible:outline-1 focus-visible:outline-sky-500">
          <Gauge id={view("gauge")} size={15} /> Provider limits
          <span id={view("account-scope")} className="text-xs font-normal text-zinc-400">All projects</span>
          <ChevronDown id={view("arrow")} size={14} className={cn("ml-auto", showLimits && "rotate-180")} />
        </button>
        {showLimits ? <ProviderLimits id={view("limits")} /> : null}
      </div>
    </div>
  );
}
