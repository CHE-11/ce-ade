import { useMemo, useState } from "react";
import type { ChatSource, ChatSourceKind, TurnStats } from "../../../../../types/agents";
import { cn } from "../../../lib/cn";
import { formatCost, formatDuration, formatExact, formatTokens, SOURCE_KINDS, SOURCE_LABELS, type StatsTotals } from "../../../lib/chat-stats";
import { domId } from "../../../lib/tree";
import { SourceKindIcon, SourceRow, StatusDot, TOOL_KIND_LABELS, ToolKindIcon, type Sid } from "./ChatStatsParts";

function Metric({ id, label, value, title }: { id: string; label: string; value: string; title?: string }) {
  return (
    <div id={id} title={title} className="flex min-w-0 flex-col">
      <span id={`${id}-label`} className="truncate text-[10px] tracking-wide text-zinc-500 uppercase">
        {label}
      </span>
      <span id={`${id}-value`} className="truncate text-sm font-semibold text-zinc-200 tabular-nums">
        {value}
      </span>
    </div>
  );
}

export function ActivitySection({ sid, totals }: { sid: Sid; totals: StatsTotals }) {
  const outcomes = [
    { key: "done", label: "Done", value: totals.done, tone: "bg-emerald-400" },
    { key: "cancelled", label: "Cancelled", value: totals.cancelled, tone: "bg-zinc-500" },
    { key: "failed", label: "Failed", value: totals.failed, tone: "bg-red-400" },
    { key: "running", label: "Running", value: totals.running, tone: "bg-sky-400" },
  ].filter((item) => item.value > 0);
  const tools = Object.entries(totals.toolCalls).sort((a, b) => b[1] - a[1]);
  const maxTool = tools[0]?.[1] ?? 0;
  const successRate = totals.finished > 0 ? Math.round((totals.done / totals.finished) * 100) : null;

  return (
    <div id={sid("chat-stats-activity-content")} className="flex flex-col gap-3">
      <div id={sid("chat-stats-activity-metrics")} className="grid grid-cols-2 gap-x-3 gap-y-2 @[22rem]:grid-cols-4">
        <Metric id={sid("chat-stats-metric-turns")} label="Turns" value={String(totals.turns)} />
        <Metric id={sid("chat-stats-metric-success")} label="Success" value={successRate === null ? "—" : `${successRate}%`} />
        <Metric id={sid("chat-stats-metric-average")} label="Avg turn" value={totals.finished ? formatDuration(totals.averageMs) : "—"} title={`Total agent time ${formatDuration(totals.totalMs)}`} />
        <Metric id={sid("chat-stats-metric-longest")} label="Longest" value={totals.finished ? formatDuration(totals.longestMs) : "—"} />
        <Metric id={sid("chat-stats-metric-tools")} label="Tool calls" value={String(totals.toolCallCount)} />
        <Metric id={sid("chat-stats-metric-permissions")} label="Permissions" value={String(totals.permissionRequests)} title="Times the agent asked for permission" />
        <Metric id={sid("chat-stats-metric-sources")} label="Sources" value={String(totals.sources.length)} />
        <Metric id={sid("chat-stats-metric-time")} label="Agent time" value={formatDuration(totals.totalMs)} />
      </div>

      {outcomes.length > 0 ? (
        <div id={sid("chat-stats-outcomes")} className="flex flex-col gap-1">
          <div id={sid("chat-stats-outcomes-bar")} className="flex h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
            {outcomes.map((item) => (
              <div id={sid(`chat-stats-outcomes-bar-${item.key}`)} key={item.key} className={item.tone} style={{ width: `${(item.value / totals.turns) * 100}%` }} title={`${item.label}: ${item.value}`} />
            ))}
          </div>
          <div id={sid("chat-stats-outcomes-legend")} className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-zinc-500">
            {outcomes.map((item) => (
              <span id={sid(`chat-stats-outcomes-legend-${item.key}`)} key={item.key} className="flex items-center gap-1">
                <span id={sid(`chat-stats-outcomes-legend-${item.key}-dot`)} className={cn("size-1.5 rounded-full", item.tone)} />
                {item.label} {item.value}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {tools.length > 0 ? (
        <ul id={sid("chat-stats-tool-kinds")} className="flex flex-col gap-1">
          {tools.map(([kind, value]) => {
            const id = sid(domId("chat-stats-tool-kind", kind));
            return (
              <li id={id} key={kind} className="flex items-center gap-1.5 text-xs">
                <ToolKindIcon id={`${id}-icon`} kind={kind} />
                <span id={`${id}-label`} className="w-20 shrink-0 truncate text-zinc-400">
                  {TOOL_KIND_LABELS[kind] ?? kind}
                </span>
                <span id={`${id}-track`} className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-zinc-800">
                  <span id={`${id}-fill`} className="block h-full rounded-full bg-zinc-500" style={{ width: `${(value / maxTool) * 100}%` }} />
                </span>
                <span id={`${id}-count`} className="w-8 shrink-0 text-right text-zinc-300 tabular-nums">
                  {value}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

const SOURCE_PAGE = 60;

function sortSources(sources: ChatSource[]) {
  return [...sources].sort((a, b) => b.count - a.count || SOURCE_KINDS.indexOf(a.kind) - SOURCE_KINDS.indexOf(b.kind) || a.label.localeCompare(b.label));
}

export function SourcesSection({ sid, sources }: { sid: Sid; sources: ChatSource[] }) {
  const [filter, setFilter] = useState<ChatSourceKind | "all">("all");
  const [showAll, setShowAll] = useState(false);
  const counts = useMemo(() => {
    const result = {} as Record<ChatSourceKind, number>;
    for (const kind of SOURCE_KINDS) result[kind] = 0;
    for (const source of sources) result[source.kind] += 1;
    return result;
  }, [sources]);
  const shown = useMemo(() => sortSources(filter === "all" ? sources : sources.filter((source) => source.kind === filter)), [filter, sources]);
  const visible = showAll ? shown : shown.slice(0, SOURCE_PAGE);

  if (sources.length === 0) {
    return (
      <p id={sid("chat-stats-sources-empty")} className="text-xs text-zinc-500">
        No sources yet. Attached files, skills, and files or pages the agent opens show up here.
      </p>
    );
  }

  const chip = (key: ChatSourceKind | "all", label: string, count: number) => (
    <button
      id={sid(`chat-stats-sources-filter-${key}`)}
      key={key}
      type="button"
      aria-pressed={filter === key}
      disabled={key !== "all" && count === 0}
      onClick={() => {
        setFilter(key);
        setShowAll(false);
      }}
      className={cn(
        "flex h-5 items-center gap-1 rounded-full border px-1.5 text-[10px] transition-colors disabled:opacity-30",
        filter === key ? "border-zinc-500 bg-zinc-800 text-zinc-100" : "border-zinc-800 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200",
      )}
    >
      {key !== "all" ? <SourceKindIcon id={sid(`chat-stats-sources-filter-${key}-icon`)} kind={key} className="size-2.5" /> : null}
      {label}
      <span id={sid(`chat-stats-sources-filter-${key}-count`)} className="text-zinc-500 tabular-nums">
        {count}
      </span>
    </button>
  );

  return (
    <div id={sid("chat-stats-sources-content")} className="flex flex-col gap-2">
      <div id={sid("chat-stats-sources-filters")} role="toolbar" aria-label="Filter sources" className="flex flex-wrap gap-1">
        {chip("all", "All", sources.length)}
        {SOURCE_KINDS.map((kind) => (counts[kind] > 0 ? chip(kind, SOURCE_LABELS[kind], counts[kind]) : null))}
      </div>
      <ul id={sid("chat-stats-sources-list")} className="-mx-1.5 flex flex-col">
        {visible.map((source, index) => (
          <SourceRow id={sid(`chat-stats-source-${index}`)} key={`${source.kind}-${source.url ?? source.path ?? source.label}`} source={source} />
        ))}
      </ul>
      {shown.length > SOURCE_PAGE ? (
        <button id={sid("chat-stats-sources-more")} type="button" onClick={() => setShowAll((value) => !value)} className="self-start text-[11px] text-sky-300 hover:underline">
          {showAll ? "Show fewer" : `Show all ${shown.length}`}
        </button>
      ) : null}
    </div>
  );
}

function TurnRow({ sid, turn, index, now }: { sid: Sid; turn: TurnStats; index: number; now: number }) {
  const [open, setOpen] = useState(false);
  const id = sid(`chat-stats-turn-${index}`);
  const duration = turn.status === null ? now - turn.startedAt : turn.durationMs;
  const tools = Object.entries(turn.toolCalls).sort((a, b) => b[1] - a[1]);
  return (
    <li id={id} className="list-none border-b border-zinc-800/60 last:border-b-0">
      <button
        id={`${id}-row`}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full min-w-0 items-center gap-2 px-1.5 py-1.5 text-left hover:bg-zinc-800/50"
      >
        <StatusDot id={`${id}-status`} status={turn.status} />
        <span id={`${id}-prompt`} className="min-w-0 flex-1 truncate text-xs text-zinc-200" title={turn.prompt}>
          {turn.prompt || "(attachments only)"}
        </span>
        <span id={`${id}-tokens`} className="shrink-0 text-[10px] text-zinc-500 tabular-nums" title={`In ${formatExact(turn.usage.input)} · Out ${formatExact(turn.usage.output)}`}>
          {formatTokens(turn.usage.input)} in · {formatTokens(turn.usage.output)} out
        </span>
        <span id={`${id}-duration`} className="w-12 shrink-0 text-right text-[10px] text-zinc-500 tabular-nums">
          {formatDuration(duration)}
        </span>
      </button>
      {open ? (
        <div id={`${id}-details`} className="flex flex-col gap-2 px-1.5 pb-2 pl-5 text-[11px] text-zinc-400">
          <dl id={`${id}-facts`} className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            <dt id={`${id}-started-label`} className="text-zinc-500">Started</dt>
            <dd id={`${id}-started`} className="truncate">{turn.startedAt ? new Date(turn.startedAt).toLocaleString() : "—"}</dd>
            <dt id={`${id}-model-label`} className="text-zinc-500">Model</dt>
            <dd id={`${id}-model`} className="truncate">{[turn.model ?? "Agent default", turn.thinking].filter(Boolean).join(" · ")}</dd>
            <dt id={`${id}-stop-label`} className="text-zinc-500">Stop</dt>
            <dd id={`${id}-stop`} className="truncate">{turn.status === null ? "Running" : (turn.stopReason ?? turn.status)}</dd>
            <dt id={`${id}-usage-label`} className="text-zinc-500">Tokens</dt>
            <dd id={`${id}-usage`} className="truncate tabular-nums">
              in {formatExact(turn.usage.input)} · out {formatExact(turn.usage.output)}
              {turn.usage.thought !== null ? ` · reasoning ${formatExact(turn.usage.thought)}` : ""}
              {turn.usage.cachedRead !== null ? ` · cached ${formatExact(turn.usage.cachedRead)}` : ""}
            </dd>
            <dt id={`${id}-cost-label`} className="text-zinc-500">Cost</dt>
            <dd id={`${id}-cost`} className="tabular-nums">{formatCost(turn.cost)}</dd>
            {turn.permissionRequests > 0 ? (
              <>
                <dt id={`${id}-permissions-label`} className="text-zinc-500">Permissions</dt>
                <dd id={`${id}-permissions`}>{turn.permissionRequests}</dd>
              </>
            ) : null}
          </dl>
          {tools.length > 0 ? (
            <div id={`${id}-tools`} className="flex flex-wrap gap-1">
              {tools.map(([kind, value]) => (
                <span id={`${id}-tool-${kind}`} key={kind} className="flex items-center gap-1 rounded bg-zinc-800/70 px-1.5 py-0.5 text-[10px] text-zinc-300">
                  <ToolKindIcon id={`${id}-tool-${kind}-icon`} kind={kind} className="size-2.5" />
                  {TOOL_KIND_LABELS[kind] ?? kind} {value}
                </span>
              ))}
            </div>
          ) : null}
          {turn.sources.length > 0 ? (
            <ul id={`${id}-sources`} className="-mx-1.5 flex flex-col">
              {sortSources(turn.sources).map((source, at) => (
                <SourceRow id={`${id}-source-${at}`} key={`${source.kind}-${source.url ?? source.path ?? source.label}`} source={source} />
              ))}
            </ul>
          ) : (
            <p id={`${id}-sources-empty`} className="text-zinc-500">No sources for this turn.</p>
          )}
        </div>
      ) : null}
    </li>
  );
}

export function TurnsSection({ sid, turns, now }: { sid: Sid; turns: TurnStats[]; now: number }) {
  if (turns.length === 0) {
    return (
      <p id={sid("chat-stats-turns-empty")} className="text-xs text-zinc-500">
        No turns recorded for this chat yet.
      </p>
    );
  }
  const newest = [...turns].reverse();
  return (
    <ul id={sid("chat-stats-turns-list")} className="-mx-1.5 flex flex-col">
      {newest.map((turn, index) => (
        <TurnRow sid={sid} key={turn.turnId} turn={turn} index={turns.length - 1 - index} now={now} />
      ))}
    </ul>
  );
}
