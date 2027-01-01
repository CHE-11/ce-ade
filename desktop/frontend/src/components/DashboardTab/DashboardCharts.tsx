import { ChevronRight } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { BUILTIN_AGENTS } from "../../lib/agent-models";
import { cn } from "../../lib/cn";
import type { DailyOutcome, Slice, TokenBreakdown } from "./insights";

export type ChartSeries = { id: string; label: string; color: string; values: number[] };

/** A provider keeps its color in every chart and filter. Custom agents share the last one. */
export function providerColor(agent: string) {
  const index = BUILTIN_AGENTS.indexOf(agent.trim().toLowerCase());
  return `var(--chart-${index < 0 ? 8 : index + 1})`;
}

export function providerOrder(agent: string) {
  const index = BUILTIN_AGENTS.indexOf(agent.trim().toLowerCase());
  return index < 0 ? BUILTIN_AGENTS.length : index;
}

const dayLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const fullDay = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });

function Swatch({ id, color }: { id: string; color: string }) {
  return <span id={id} aria-hidden className="size-2 shrink-0 rounded-[2px]" style={{ background: color }} />;
}

/** Values for one column. It opens beside the column or above the chart, so the marks stay visible, and never leaves the chart sideways. */
function Tooltip({ id, index, count, above = false, children }: { id: string; index: number; count: number; above?: boolean; children: ReactNode }) {
  const center = (index + 0.5) / count;
  const style = above ? { left: `${center * 100}%`, transform: `translateX(${-center * 100}%)` }
    : center < 0.5 ? { left: `calc(${((index + 1) / count) * 100}% + 8px)` } : { right: `calc(${(1 - index / count) * 100}% + 8px)` };
  return (
    <div
      id={id}
      role="status"
      className={cn(
        "pointer-events-none absolute z-20 w-max max-w-[min(16rem,90%)] rounded-md [overflow-wrap:anywhere] border border-zinc-700 bg-zinc-900 px-2.5 py-2 text-xs text-zinc-200 shadow-lg",
        above ? "bottom-full mb-1" : "top-0",
      )}
      style={style}
    >
      {children}
    </div>
  );
}

type ColumnsProps = {
  id: string;
  label: string;
  days: number[];
  series: ChartSeries[];
  ticks: number[];
  format: (value: number) => string;
  className?: string;
};

/** Daily columns grouped in legend order. Arrow keys read the same values the pointer shows. */
export function GroupedColumns({ id, label, days, series, ticks, format, className }: ColumnsProps) {
  const [active, setActive] = useState<number | null>(null);
  const top = ticks.at(-1) || 1;
  const activeRows = active === null ? [] : series.filter((row) => row.values[active] > 0);
  const every = Math.ceil(days.length / 7);
  const move = (event: KeyboardEvent) => {
    const current = active ?? days.length - 1;
    const next = event.key === "ArrowLeft" ? current - 1 : event.key === "ArrowRight" ? current + 1
      : event.key === "Home" ? 0 : event.key === "End" ? days.length - 1 : null;
    if (event.key === "Escape" && active !== null) {
      event.stopPropagation();
      setActive(null);
    }
    if (next === null) return;
    event.preventDefault();
    setActive(Math.min(days.length - 1, Math.max(0, next)));
  };
  return (
    <div
      id={id}
      role="group"
      aria-label={`${label}. Use the arrow keys to read each day.`}
      tabIndex={0}
      onKeyDown={move}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) setActive((current) => current ?? days.length - 1);
      }}
      onBlur={() => setActive(null)}
      className={cn("rounded-sm outline-none focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:outline-sky-500", className)}
    >
      <div id={`${id}-plot`} className="relative ml-16 h-44" onPointerLeave={() => setActive(null)}>
        {ticks.map((tick, index) => (
          <div id={`${id}-tick-${index}`} key={tick} aria-hidden className="absolute inset-x-0 border-t border-zinc-800" style={{ bottom: `${(tick / top) * 100}%` }}>
            <span id={`${id}-tick-${index}-label`} className="absolute right-full -translate-y-1/2 pr-2 text-[11px] whitespace-nowrap text-zinc-500 tabular-nums">{format(tick)}</span>
          </div>
        ))}
        <div id={`${id}-columns`} className="absolute inset-0 flex">
          {days.map((day, index) => (
            <div
              id={`${id}-day-${index}`}
              key={day}
              onPointerEnter={() => setActive(index)}
              className={cn("flex h-full min-w-0 flex-1 justify-center rounded-t-sm", active === index && "bg-zinc-100/5")}
            >
              <span id={`${id}-day-${index}-group`} className="flex w-4/5 items-end justify-center gap-[min(3px,4%)]">
                {series.map((row) => row.values[index] > 0 ? (
                  <span
                    id={`${id}-day-${index}-${row.id}`}
                    key={row.id}
                    className="min-h-px max-w-6 flex-1 rounded-t-[4px]"
                    style={{ background: row.color, height: `${(row.values[index] / top) * 100}%` }}
                  />
                ) : null)}
              </span>
            </div>
          ))}
        </div>
        {active !== null ? (
          <Tooltip id={`${id}-tooltip`} index={active} count={days.length}>
            <p id={`${id}-tooltip-day`} className="font-medium text-zinc-100">{fullDay.format(days[active])}</p>
            <dl id={`${id}-tooltip-values`} className="mt-1 space-y-0.5">
              {activeRows.map((row) => (
                <div id={`${id}-tooltip-${row.id}`} key={row.id} className="flex items-center gap-2">
                  <Swatch id={`${id}-tooltip-${row.id}-swatch`} color={row.color} />
                  <dt id={`${id}-tooltip-${row.id}-name`} className="flex-1 pr-4 text-zinc-400">{row.label}</dt>
                  <dd id={`${id}-tooltip-${row.id}-value`} className="tabular-nums">{format(row.values[active])}</dd>
                </div>
              ))}
              {!activeRows.length ? <p id={`${id}-tooltip-none`} className="text-zinc-400">Nothing recorded</p> : null}
            </dl>
          </Tooltip>
        ) : null}
      </div>
      <div id={`${id}-dates`} aria-hidden className="mt-1.5 mb-4 ml-16 flex h-5 text-xs text-zinc-400">
        {days.map((day, index) => (
          <span id={`${id}-date-${index}`} key={day} className="flex min-w-0 flex-1 justify-center">
            {(days.length - 1 - index) % every === 0 ? (
              <span
                id={`${id}-date-${index}-label`}
                className={cn("whitespace-nowrap", (Math.floor((days.length - 1 - index) / every) % 2) && "hidden @xl:inline")}
              >
                {dayLabel.format(day)}
              </span>
            ) : null}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Names every series with its total, with optional click-to-isolate filtering. */
export function ChartLegend({
  id,
  series,
  format,
  isolatedId,
  onToggle,
}: {
  id: string;
  series: ChartSeries[];
  format: (value: number) => string;
  isolatedId?: string | null;
  onToggle?: (seriesId: string) => void;
}) {
  return (
    <ul id={id} className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
      {series.map((row) => {
        const active = isolatedId === row.id;
        const dimmed = Boolean(isolatedId && !active);
        const total = format(row.values.reduce((sum, value) => sum + value, 0));
        if (onToggle && series.length > 1) {
          return (
            <li id={`${id}-${row.id}`} key={row.id}>
              <button
                id={`${id}-${row.id}-btn`}
                type="button"
                aria-pressed={active}
                title={active ? "Show all providers" : `Isolate ${row.label}`}
                onClick={() => onToggle(row.id)}
                className={cn(
                  "flex items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-zinc-900 focus-visible:outline-1 focus-visible:outline-sky-500",
                  active && "bg-zinc-800/80",
                  dimmed && "opacity-45",
                )}
              >
                <Swatch id={`${id}-${row.id}-swatch`} color={row.color} />
                <span id={`${id}-${row.id}-name`} className="text-zinc-400">{row.label}</span>
                <span id={`${id}-${row.id}-value`} className="font-medium text-zinc-200 tabular-nums">{total}</span>
              </button>
            </li>
          );
        }
        return (
          <li id={`${id}-${row.id}`} key={row.id} className="flex items-center gap-1.5">
            <Swatch id={`${id}-${row.id}-swatch`} color={row.color} />
            <span id={`${id}-${row.id}-name`} className="text-zinc-400">{row.label}</span>
            <span id={`${id}-${row.id}-value`} className="font-medium text-zinc-200 tabular-nums">{total}</span>
          </li>
        );
      })}
    </ul>
  );
}

type BarsProps<T extends Slice> = {
  id: string;
  rows: T[];
  format: (value: number) => string;
  icon?: (row: T) => ReactNode;
  onSelect?: (row: T) => void;
  selectTitle?: (row: T) => string;
  empty: string;
  limit?: number;
};

/** Ranked bars. Rows past the limit are added up in one last row, so the total stays complete. */
export function RankedBars<T extends Slice>({ id, rows, format, icon, onSelect, selectTitle, empty, limit = 6 }: BarsProps<T>) {
  const [all, setAll] = useState(false);
  if (!rows.length) return <p id={`${id}-empty`} className="text-xs text-zinc-500">{empty}</p>;
  const folds = rows.length > limit + 1;
  const shown = folds && !all ? rows.slice(0, limit) : rows;
  const rest = folds && !all ? rows.slice(limit).reduce((sum, row) => sum + row.value, 0) : 0;
  const top = Math.max(rows[0].value, rest);
  const bar = (key: string, name: string, value: number, mark: ReactNode, row?: T, muted = false) => {
    const inner = (
      <>
        <span id={`${id}-${key}-label`} className="flex min-w-0 items-center gap-1.5 text-zinc-300" title={name}>
          {mark}
          <span id={`${id}-${key}-name`} className="truncate">{name}</span>
        </span>
        <span id={`${id}-${key}-track`} aria-hidden className="h-2">
          <span
            id={`${id}-${key}-bar`}
            className={cn("block h-2 min-w-0.5 rounded-r-[4px]", muted && "bg-zinc-600")}
            style={{ width: `${(value / top) * 100}%`, background: muted ? undefined : "var(--chart-scale)" }}
          />
        </span>
        <span id={`${id}-${key}-value`} className="flex min-w-10 items-center justify-end gap-1 font-medium text-zinc-200 tabular-nums">
          {format(value)}
          {row && onSelect ? <ChevronRight id={`${id}-${key}-arrow`} size={12} className="shrink-0 text-zinc-500 opacity-0 group-hover/bar:opacity-100 group-focus-visible/bar:opacity-100" /> : null}
        </span>
      </>
    );
    if (row && onSelect) {
      return (
        <li id={`${id}-${key}`} key={key}>
          <button
            id={`${id}-${key}-btn`}
            type="button"
            title={selectTitle?.(row) ?? name}
            onClick={() => onSelect(row)}
            className="group/bar grid h-7 w-full grid-cols-[minmax(0,1fr)_minmax(3rem,1fr)_auto] items-center gap-3 rounded px-1 text-left text-xs hover:bg-zinc-900 focus-visible:outline-1 focus-visible:outline-sky-500"
          >
            {inner}
          </button>
        </li>
      );
    }
    return (
      <li id={`${id}-${key}`} key={key} className="grid h-7 grid-cols-[minmax(0,1fr)_minmax(3rem,1fr)_auto] items-center gap-3 px-1 text-xs">
        {inner}
      </li>
    );
  };
  return (
    <div id={id}>
      <ol id={`${id}-rows`}>
        {shown.map((row, index) => bar(String(index), row.label, row.value, icon?.(row), row))}
        {rest > 0 ? bar("rest", `${rows.length - limit} more`, rest, null, undefined, true) : null}
      </ol>
      {folds ? (
        <button
          id={`${id}-more`}
          type="button"
          onClick={() => setAll(!all)}
          className="mt-1 rounded text-xs text-zinc-500 hover:text-zinc-200 focus-visible:outline-1 focus-visible:outline-sky-500"
        >
          {all ? "Show fewer" : "Show all"}
        </button>
      ) : null}
    </div>
  );
}

/** Daily stacked turn outcomes (completed / stopped / failed). */
export function OutcomeBars({ id, days, outcomes }: { id: string; days: number[]; outcomes: DailyOutcome[] }) {
  const [active, setActive] = useState<number | null>(null);
  const top = Math.max(1, ...outcomes.map((o) => o.done + o.stopped + o.failed));
  return (
    <div id={id} className="space-y-2">
      <div
        id={`${id}-plot`}
        role="img"
        aria-label="Daily turn outcomes: completed, stopped and failed"
        className="relative flex h-24 items-end gap-1 border-b border-zinc-800 pt-2"
        onPointerLeave={() => setActive(null)}
      >
        {outcomes.map((day, index) => {
          const total = day.done + day.stopped + day.failed;
          return (
            <div
              id={`${id}-day-${index}`}
              key={days[index]}
              onPointerEnter={() => setActive(index)}
              className={cn("flex h-full min-w-0 flex-1 flex-col justify-end rounded-t-sm px-px", active === index && "bg-zinc-100/5")}
            >
              {total > 0 ? (
                <div
                  id={`${id}-day-${index}-stack`}
                  className="flex w-full flex-col-reverse overflow-hidden rounded-t-[3px]"
                  style={{ height: `${Math.max(4, (total / top) * 100)}%` }}
                >
                  {day.done > 0 ? <span id={`${id}-day-${index}-done`} className="bg-emerald-500/80" style={{ flexGrow: day.done }} /> : null}
                  {day.stopped > 0 ? <span id={`${id}-day-${index}-stopped`} className="bg-zinc-500/80" style={{ flexGrow: day.stopped }} /> : null}
                  {day.failed > 0 ? <span id={`${id}-day-${index}-failed`} className="bg-red-400/90" style={{ flexGrow: day.failed }} /> : null}
                </div>
              ) : (
                <span id={`${id}-day-${index}-empty`} className="block h-px w-full bg-zinc-800" />
              )}
            </div>
          );
        })}
        {active !== null ? (
          <Tooltip id={`${id}-tooltip`} index={active} count={days.length} above>
            <p id={`${id}-tooltip-day`} className="font-medium text-zinc-100">{fullDay.format(days[active])}</p>
            <p id={`${id}-tooltip-counts`} className="mt-0.5 text-zinc-300 tabular-nums">
              {outcomes[active].done} completed · {outcomes[active].stopped} stopped · {outcomes[active].failed} failed
            </p>
          </Tooltip>
        ) : null}
      </div>
      <div id={`${id}-legend`} className="flex flex-wrap items-center gap-4 text-[11px] text-zinc-400">
        <span id={`${id}-legend-done`} className="flex items-center gap-1.5"><span id={`${id}-legend-done-dot`} className="size-2 rounded-[2px] bg-emerald-500/80" />Completed</span>
        <span id={`${id}-legend-stopped`} className="flex items-center gap-1.5"><span id={`${id}-legend-stopped-dot`} className="size-2 rounded-[2px] bg-zinc-500/80" />Stopped</span>
        <span id={`${id}-legend-failed`} className="flex items-center gap-1.5"><span id={`${id}-legend-failed-dot`} className="size-2 rounded-[2px] bg-red-400/90" />Failed</span>
      </div>
    </div>
  );
}

/** Proportional token composition bar (input, cached read, output, thinking). */
export function TokenCompositionBar({ id, breakdown, format }: { id: string; breakdown: TokenBreakdown; format: (value: number) => string }) {
  if (!breakdown.total) return null;
  const segments = [
    { key: "input", label: "Input", value: breakdown.input, color: "bg-sky-400/85" },
    { key: "cached", label: "Cached read", value: breakdown.cachedRead, color: "bg-emerald-400/80" },
    { key: "output", label: "Output", value: breakdown.output, color: "bg-violet-400/85" },
    { key: "thought", label: "Thinking", value: breakdown.thought, color: "bg-amber-400/80" },
  ].filter((seg) => seg.value > 0);
  return (
    <div id={id} className="space-y-2">
      <div id={`${id}-bar`} aria-hidden className="flex h-2.5 gap-0.5 overflow-hidden rounded-sm bg-zinc-900">
        {segments.map((seg) => (
          <span id={`${id}-seg-${seg.key}`} key={seg.key} className={seg.color} style={{ flexGrow: seg.value }} />
        ))}
      </div>
      <div id={`${id}-legend`} className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
        {segments.map((seg) => {
          const pct = Math.round((seg.value / breakdown.total) * 100);
          return (
            <span id={`${id}-item-${seg.key}`} key={seg.key} className="flex items-center gap-1.5">
              <span id={`${id}-dot-${seg.key}`} className={cn("size-2 rounded-[2px]", seg.color)} />
              <span id={`${id}-label-${seg.key}`} className="text-zinc-400">{seg.label}</span>
              <span id={`${id}-val-${seg.key}`} className="font-medium text-zinc-200 tabular-nums">{format(seg.value)} ({pct}%)</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

const WEEKDAYS = Array.from({ length: 7 }, (_, index) => new Date(2024, 0, 1 + index));
const narrowWeekday = new Intl.DateTimeFormat(undefined, { weekday: "narrow" });
const shortWeekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const longWeekday = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const hourLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
const hourAt = (hour: number) => hourLabel.format(new Date(2024, 0, 1, hour));

/** When turns start, by weekday and hour. */
export function HourHeatmap({ id, hours }: { id: string; hours: number[][] }) {
  const [active, setActive] = useState<{ day: number; hour: number } | null>(null);
  const top = Math.max(1, ...hours.flat());
  const busiest = hours.flatMap((row, day) => row.map((count, hour) => ({ day, hour, count }))).reduce((best, cell) => cell.count > best.count ? cell : best);
  const shown = active ?? (busiest.count ? busiest : null);
  const count = shown ? hours[shown.day][shown.hour] : 0;
  const move = (event: KeyboardEvent) => {
    const { day, hour } = active ?? busiest;
    if (event.key === "Escape") {
      setActive(null);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    setActive({
      day: event.key === "ArrowDown" ? (day + 1) % 7 : event.key === "ArrowUp" ? (day + 6) % 7 : day,
      hour: event.key === "ArrowRight" ? (hour + 1) % 24 : event.key === "ArrowLeft" ? (hour + 23) % 24
        : event.key === "Home" ? 0 : event.key === "End" ? 23 : hour,
    });
  };
  const summary = shown ? `${longWeekday.format(WEEKDAYS[shown.day])} at ${hourAt(shown.hour)}: ${count} ${count === 1 ? "turn" : "turns"}` : "Nothing recorded";
  return (
    <div id={id}>
      <div
        id={`${id}-grid`}
        role="group"
        aria-label="Turns by local hour. Use arrow keys to explore."
        tabIndex={0}
        aria-describedby={id + "-summary"}
        onKeyDown={move}
        onBlur={() => setActive(null)}
        onFocus={() => setActive(busiest)}
        onPointerLeave={() => setActive(null)}
        className="grid grid-cols-[2.25rem_repeat(24,minmax(0,1fr))] gap-0.5 rounded-sm focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:outline-sky-500"
      >
        {hours.map((row, day) => [
          <span id={`${id}-day-${day}`} key={`day-${day}`} className="flex items-center text-[11px] text-zinc-500">{shortWeekday.format(WEEKDAYS[day])}</span>,
          ...row.map((value, hour) => (
            <span
              id={`${id}-cell-${day}-${hour}`}
              key={`${day}-${hour}`}
              onPointerEnter={() => setActive({ day, hour })}
              className={cn("h-4 rounded-[2px] bg-zinc-900", active?.day === day && active.hour === hour && "outline-1 outline-zinc-300")}
              style={value ? { background: `color-mix(in oklab, var(--chart-scale) ${Math.round(25 + 75 * (value / top))}%, var(--app-zinc-950))` } : undefined}
            />
          )),
        ])}
        <span id={`${id}-corner`} />
        {Array.from({ length: 24 }, (_, hour) => (
          <span id={`${id}-hour-${hour}`} key={hour} className="mt-1 text-[11px] whitespace-nowrap text-zinc-500">{hour % 6 === 0 ? hourAt(hour) : ""}</span>
        ))}
      </div>
      <p id={`${id}-summary`} role="status" className="mt-2 text-xs text-zinc-400">{active || !shown ? summary : `Busiest: ${summary}`}</p>
    </div>
  );
}

/** A small unlabeled trend. The caller puts the numbers next to it. */
export function MiniColumns({ id, label, days, values }: { id: string; label: string; days: number[]; values: number[] }) {
  const [active, setActive] = useState<number | null>(null);
  const top = Math.max(1, ...values);
  return (
    <div id={id} role="img" aria-label={label} className="relative mb-5 flex h-12 border-b border-zinc-800" onPointerLeave={() => setActive(null)}>
      {values.map((value, index) => (
        <span id={`${id}-day-${index}`} key={days[index]} onPointerEnter={() => setActive(index)} className="relative flex min-w-0 flex-1 items-end justify-center px-px">
          <span id={id + "-weekday-" + index} className="absolute top-full pt-0.5 text-[10px] text-zinc-500">{narrowWeekday.format(days[index])}</span>
          <span
            id={`${id}-day-${index}-bar`}
            className={cn("block w-full max-w-3 rounded-t-[3px]", !value && "bg-zinc-700", active !== null && active !== index && "opacity-50")}
            style={{ height: value ? `max(2px, ${(value / top) * 100}%)` : "2px", background: value ? "var(--chart-scale)" : undefined }}
          />
        </span>
      ))}
      {active !== null ? (
        <Tooltip id={`${id}-tooltip`} index={active} count={values.length} above>
          {dayLabel.format(days[active])}: {values[active]} {values[active] === 1 ? "turn" : "turns"}
        </Tooltip>
      ) : null}
    </div>
  );
}
