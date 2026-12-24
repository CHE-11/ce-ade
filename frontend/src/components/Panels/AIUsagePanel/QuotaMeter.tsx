import type { QuotaWindow } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { countdown, meter } from "../../../lib/provider-usage";

export function QuotaMeter({ id, row, remaining, now }: {
  id: string; row: QuotaWindow; remaining: boolean; now: number;
}) {
  const { value, text } = meter(row, remaining);
  const used = row.usedPercent ?? 0;
  const date = row.resetsAt == null ? null : new Date(row.resetsAt).toLocaleString();
  return <div id={id} className="space-y-1 tabular-nums">
    <div id={id + "-label"} className="flex flex-wrap justify-between gap-x-2">
      <span id={id + "-name"} className="break-words text-zinc-300">{row.label}</span>
      <span id={id + "-value"} className="font-medium">{text}</span>
    </div>
    {!row.unlimited && value != null && <div id={id + "-meter"} role="meter"
      aria-label={row.label + (remaining ? " remaining" : " used")} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.min(value, 100)} aria-valuetext={text}
      className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
      <div id={id + "-bar"} style={{ width: Math.min(100, value) + "%" }}
        className={cn("h-full rounded-full", used >= 95 ? "bg-red-500" : used >= 80 ? "bg-amber-500" : "bg-sky-500")} />
    </div>}
    {date && row.resetsAt != null && <div id={id + "-reset"} tabIndex={0} title={date}
      aria-label={"Reset " + date} className="group w-fit text-xs text-zinc-400 focus-visible:outline-sky-500">
      <span id={id + "-relative"} className="group-focus:hidden">{row.resetsAt > now ? "Resets in " : ""}{countdown(row.resetsAt - now)}</span>
      <span id={id + "-date"} className="hidden group-focus:inline">{date}</span>
    </div>}
  </div>;
}
