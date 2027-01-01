import { ArrowUpRight, ChartNoAxesColumn, Check, ChevronDown, Copy, Gauge } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { formatDuration, formatTokens, readChatStats } from "../../lib/chat-stats";
import { cn } from "../../lib/cn";
import { reportedTokens } from "../../lib/local-provider-usage";
import { projectOwner } from "../../lib/paths";
import { supported } from "../../lib/provider-usage";
import { usageStore } from "../../lib/provider-usage-store";
import { stateEntries } from "../../lib/workspace-state";
import { useChatProviders } from "../Agent/useChatProviders";
import { useLocalTurns } from "../Panels/AIUsagePanel/LocalUsageView";
import { ProviderUsageRow } from "../Panels/AIUsagePanel/ProviderUsageRow";
import { useClock } from "./clock";
import { useDashboardState } from "./dashboard-state";
import { DASHBOARD_METRICS, writeDashboardView, type DashboardView } from "./dashboard-view";
import { ChartLegend, GroupedColumns, HourHeatmap, MiniColumns, OutcomeBars, providerColor, providerOrder, RankedBars, TokenCompositionBar } from "./DashboardCharts";
import { ProviderIcon, Section, Segmented, TextButton } from "./DashboardParts";
import { axisTicks, buildInsights, changeLabel, PERIODS, statChats, type Period, type Totals } from "./insights";
import type { Dashboard } from "./useDashboard";

type Measure = DashboardView["measure"];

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
  const stats = useMemo(
    () => buildInsights(projectId ? chats.filter((chat) => chat.projectId === projectId) : chats, period, measure, new Date()),
    [chats, projectId, period, measure, day],
  );
  return stats;
}

const number = (value: number) => value.toLocaleString();

function formatCurrency(value: number, currency: string) {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: value < 1 ? 4 : 2 }).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}

function measureOf(totals: Totals, measure: Measure) {
  if (measure === "time") return totals.durationMs;
  if (measure === "tokens" && !totals.tokenTurns) return null;
  if (measure === "cost" && !totals.costTurns) return null;
  return totals[measure];
}

function coverage(totals: Totals, measure: Measure) {
  if (measure === "tokens") return totals.tokenTurns;
  if (measure === "cost") return totals.costTurns;
  return totals.turns;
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
    <Section
      id={id}
      title="Last 7 days"
      action={
        <TextButton id={id + "-open"} className="flex items-center gap-1" onClick={() => writeDashboardView({ view: "insights" })}>
          Insights <ArrowUpRight id={id + "-icon"} size={13} />
        </TextButton>
      }
    >
      {totals.turns ? (
        <>
          <div id={id + "-summary"} className="mb-3 flex items-center gap-4">
            <div id={id + "-total"} className="shrink-0">
              <p id={id + "-count"} className="text-[20px] font-medium text-zinc-100 tabular-nums">
                {number(totals.turns)}{" "}
                <span id={id + "-unit"} className="text-xs font-normal text-zinc-400">{totals.turns === 1 ? "turn" : "turns"}</span>
              </p>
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

/** Share account readings with AI Usage while this section is expanded. */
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
  useEffect(() => (awake ? usageStore.watch(JSON.parse(membership)) : undefined), [membership, awake]);
  const today = new Date(now).setHours(0, 0, 0, 0);
  const providers = useMemo<string[]>(() => JSON.parse(membership), [membership]);
  const week = useLocalTurns(providers, "Last 7 days", String(today), awake);
  return (
    <div id={id} className="grid min-w-0 grid-cols-1 gap-x-6 text-xs text-zinc-300 @2xl:grid-cols-2 @5xl:grid-cols-3">
      {names.map((name) => {
        const turns = week?.get(name) ?? [];
        return (
          <ProviderUsageRow
            id={id + "-" + name}
            key={name}
            name={name}
            label={labelOf(name)}
            turns={turns.length}
            weekTokens={reportedTokens(turns)}
            localTokens={reportedTokens(turns.filter((turn) => turn.startedAt >= today))}
            reading={readings.get(name)}
            now={now}
            remaining={false}
            refresh={() => usageStore.refresh(name)}
          />
        );
      })}
      {!names.length ? <p id={id + "-empty"}>No enabled providers report account limits.</p> : null}
    </div>
  );
}

export function DashboardInsights({ id, data, projectId, settings }: Props & { settings: DashboardView }) {
  const { period, showLimits } = settings;
  const [isolatedProvider, setIsolatedProvider] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const probe = useStats(data.places, projectId, period, settings.measure);
  const hasCost = probe.totals.costTurns > 0;
  const measure: Measure = settings.measure === "cost" && !hasCost ? "turns" : settings.measure;
  const stats = measure === settings.measure ? probe : buildInsights(
    (() => {
      const owners = data.places.map(({ id: pid, name, path }) => ({ id: pid, name, owner: projectOwner(path) }));
      const chats = statChats(stateEntries("chat-stats:"), owners, readChatStats);
      return projectId ? chats.filter((chat) => chat.projectId === projectId) : chats;
    })(),
    period,
    measure,
    new Date(),
  );

  const { totals, previous, days, efficiency, dailyOutcomes, tokenBreakdown } = stats;
  const allSeries = stats.series
    .map(({ agent, values }) => ({
      id: encodeURIComponent(agent),
      label: data.labelOf(agent),
      color: providerColor(agent),
      values,
      order: providerOrder(agent),
    }))
    .sort((a, b) => a.order - b.order);

  const activeSeries = isolatedProvider && allSeries.some((s) => s.id === isolatedProvider)
    ? allSeries.filter((s) => s.id === isolatedProvider)
    : allSeries;

  const format = (value: number, unit: Measure = measure) =>
    unit === "time" ? formatDuration(value)
      : unit === "tokens" ? formatTokens(value)
        : unit === "cost" ? formatCurrency(value, stats.currency)
          : number(value);

  const highest = Math.max(0, ...activeSeries.map(({ values }) => Math.max(...values)));
  const metrics = DASHBOARD_METRICS.filter((metric) => metric.id !== "cost" || hasCost);
  const label = metrics.find((metric) => metric.id === measure)!.label;
  const view = (key: string) => id + "-" + key;

  const copySummary = () => {
    const scope = projectId ? data.places.find((p) => p.id === projectId)?.name ?? "Selected project" : "All projects";
    const lines = [
      `# Agent Activity (${scope}, last ${period} days)`,
      `- Turns: ${number(totals.turns)} (${efficiency.completionRate}% completed, ${number(totals.failed)} failed, ${number(totals.stopped)} stopped)`,
      `- Agent time: ${formatDuration(totals.durationMs)} (avg ${formatDuration(efficiency.avgDurationMs)} / turn)`,
      totals.tokenTurns ? `- Tokens: ${formatTokens(totals.tokens)} (reported for ${totals.tokenTurns}/${totals.turns} turns)` : "",
      hasCost ? `- Cost: ${formatCurrency(totals.cost, stats.currency)} (reported for ${totals.costTurns}/${totals.turns} turns)` : "",
      `- Tool calls: ${number(totals.toolCalls)} (${efficiency.toolsPerTurn}/turn) · Approvals: ${number(totals.approvals)}`,
    ].filter(Boolean).join("\n");
    void navigator.clipboard.writeText(lines).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }, () => {});
  };

  return (
    <div id={id} className="space-y-6">
      <header id={view("header")} className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={view("title")} className="text-base font-medium text-zinc-100">Agent activity</h2>
        <div id={view("controls")} className="flex flex-wrap items-center gap-2">
          {totals.turns ? (
            <TextButton id={view("copy")} className="flex items-center gap-1" title="Copy Markdown summary" onClick={copySummary}>
              {copied ? <Check id={view("copy-icon")} size={12} className="text-emerald-400" /> : <Copy id={view("copy-icon")} size={12} />}
              {copied ? "Copied" : "Copy summary"}
            </TextButton>
          ) : null}
          <Segmented
            id={view("period")}
            label="Reporting period"
            value={period}
            options={PERIODS.map((value) => ({ value, label: value + " days" }))}
            onChange={(nextPeriod) => writeDashboardView({ period: nextPeriod })}
          />
        </div>
      </header>
      {totals.turns ? (
        <>
          <div id={view("metrics")} role="group" aria-label="Chart metric" className={cn("grid grid-cols-1 gap-2 @md:grid-cols-3", hasCost && "@3xl:grid-cols-4")}>
            {metrics.map(({ id: key, label: metricLabel }) => {
              const value = measureOf(totals, key);
              const reports = coverage(totals, key);
              const change = previous && value !== null && reports === totals.turns && coverage(previous, key) === previous.turns
                ? changeLabel(value, measureOf(previous, key) ?? undefined) : "";
              return (
                <button
                  id={view(key)}
                  key={key}
                  type="button"
                  aria-pressed={measure === key}
                  onClick={() => writeDashboardView({ measure: key })}
                  className="min-w-0 rounded-lg border border-zinc-800 px-3 py-2.5 text-left hover:bg-zinc-900 focus-visible:outline-1 focus-visible:outline-sky-500 aria-pressed:border-sky-500/60 aria-pressed:bg-sky-500/5"
                >
                  <span id={view(key + "-label")} className="block text-xs text-zinc-400">{metricLabel}</span>
                  <span id={view(key + "-value")} className="mt-0.5 block text-lg font-medium text-zinc-100 tabular-nums [overflow-wrap:anywhere]">
                    {value === null ? "—" : format(value, key)}
                  </span>
                  <span id={view(key + "-detail")} className="block text-[11px] text-zinc-400">
                    {value === null ? "Not reported" : reports !== totals.turns ? `Reported for ${reports} of ${totals.turns} turns`
                      : change ? `${change} vs prior ${period} days` : `Last ${period} days`}
                  </span>
                </button>
              );
            })}
          </div>
          <Section id={view("daily")} title={label + " by provider"}>
            {activeSeries.length ? (
              <>
                <GroupedColumns
                  key={`${period}-${isolatedProvider ?? "all"}`}
                  id={view("chart")}
                  label={label}
                  days={days}
                  series={activeSeries}
                  ticks={axisTicks(highest, measure)}
                  format={format}
                  className="mt-5 mr-5"
                />
                <ChartLegend
                  id={view("legend")}
                  series={allSeries}
                  format={format}
                  isolatedId={isolatedProvider}
                  onToggle={(seriesId) => setIsolatedProvider((cur) => (cur === seriesId ? null : seriesId))}
                />
              </>
            ) : <p id={view("missing")} className="py-4 text-xs text-zinc-400">No provider reported {label.toLowerCase()} in this period. Select a different metric above.</p>}
          </Section>

          <div id={view("efficiency")} className="grid grid-cols-2 gap-2 border-y border-zinc-800 py-3 text-xs @2xl:grid-cols-4">
            <div id={view("eff-rate")}>
              <span id={view("eff-rate-label")} className="block text-[11px] text-zinc-400">Completion rate</span>
              <span id={view("eff-rate-value")} className="text-sm font-medium text-zinc-100 tabular-nums">{efficiency.completionRate}%</span>
            </div>
            <div id={view("eff-duration")}>
              <span id={view("eff-duration-label")} className="block text-[11px] text-zinc-400">Avg turn time</span>
              <span id={view("eff-duration-value")} className="text-sm font-medium text-zinc-100 tabular-nums">{formatDuration(efficiency.avgDurationMs)}</span>
            </div>
            <div id={view("eff-tools")}>
              <span id={view("eff-tools-label")} className="block text-[11px] text-zinc-400">Tools / turn</span>
              <span id={view("eff-tools-value")} className="text-sm font-medium text-zinc-100 tabular-nums">{efficiency.toolsPerTurn} ({number(totals.toolCalls)})</span>
            </div>
            <div id={view("eff-approvals")}>
              <span id={view("eff-approvals-label")} className="block text-[11px] text-zinc-400">Approvals</span>
              <span id={view("eff-approvals-value")} className="text-sm font-medium text-zinc-100 tabular-nums">{number(totals.approvals)} ({efficiency.approvalsPerTurn}/turn)</span>
            </div>
          </div>

          <div id={view("health")} className="grid min-w-0 grid-cols-1 gap-6 @3xl:grid-cols-2 @3xl:gap-x-10">
            <Section id={view("outcomes-chart")} title="Daily turn outcomes">
              <OutcomeBars id={view("outcome-bars")} days={days} outcomes={dailyOutcomes} />
            </Section>
            {tokenBreakdown.total > 0 ? (
              <Section id={view("token-mix")} title="Token composition">
                <TokenCompositionBar id={view("token-bars")} breakdown={tokenBreakdown} format={formatTokens} />
              </Section>
            ) : (
              <Section id={view("summary")} title="Turn summary">
                <Outcomes id={view("outcomes")} totals={totals} />
              </Section>
            )}
          </div>

          <div id={view("breakdowns")} className="grid min-w-0 grid-cols-1 gap-6 @3xl:grid-cols-2 @3xl:gap-x-10">
            <Section id={view("projects")} title={label + " by project"}>
              <RankedBars
                id={view("project-bars")}
                rows={stats.projects}
                format={format}
                empty="No data for this metric."
                selectTitle={(row) => `Filter insights by ${row.label}`}
                onSelect={(row) => {
                  if (data.places.some((p) => p.id === row.id)) {
                    useDashboardState.setState({ projectId: projectId === row.id ? null : row.id });
                  }
                }}
              />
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
            <RankedBars
              id={view("chat-bars")}
              rows={stats.chats}
              format={format}
              empty="No data for this metric."
              selectTitle={(row) => `Open "${row.label}" in ${row.projectName}`}
              onSelect={(row) => { void data.openChatAt?.(row.projectId, row.agent, row.session); }}
              icon={(row) => <ProviderIcon id={view("chat-" + encodeURIComponent(row.id))} agent={row.agent} />}
            />
          </Section>
        </>
      ) : (
        <p id={view("empty")} className="flex items-center gap-2 rounded-lg border border-zinc-800 p-4 text-[13px] text-zinc-400">
          <ChartNoAxesColumn id={view("empty-icon")} size={16} /> No finished turns in this period. Try a longer period or another project.
        </p>
      )}
      <p id={view("note")} className="text-xs text-zinc-400">Based on up to 200 saved turns per chat. Times can overlap. Token and cost totals include reported values only.</p>
      <div id={view("accounts")} className="border-t border-zinc-800 pt-3">
        <button
          id={view("limits-toggle")}
          type="button"
          aria-expanded={showLimits}
          title="Read account usage using the enabled provider CLIs"
          onClick={() => writeDashboardView({ showLimits: !showLimits })}
          className="flex w-full items-center gap-2 rounded py-1 text-[13px] font-medium text-zinc-200 hover:text-zinc-50 focus-visible:outline-1 focus-visible:outline-sky-500"
        >
          <Gauge id={view("gauge")} size={15} /> Provider limits
          <span id={view("account-scope")} className="text-xs font-normal text-zinc-400">All projects</span>
          <ChevronDown id={view("arrow")} size={14} className={cn("ml-auto", showLimits && "rotate-180")} />
        </button>
        {showLimits ? <ProviderLimits id={view("limits")} /> : null}
      </div>
    </div>
  );
}
