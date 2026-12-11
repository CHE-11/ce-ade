import { Gauge } from "lucide-react";
import type { ChatCost, ContextWindow, TokenUsage } from "../../../../../types/agents";
import { cn } from "../../../lib/cn";
import { formatCost, formatExact, formatTokens, type TokenField } from "../../../lib/chat-stats";
import type { Sid } from "./ChatStatsParts";

const CARDS: { field: TokenField; label: string; tone: string }[] = [
  { field: "input", label: "Tokens in", tone: "text-sky-300" },
  { field: "output", label: "Tokens out", tone: "text-emerald-300" },
  { field: "total", label: "Total", tone: "text-zinc-100" },
  { field: "thought", label: "Reasoning", tone: "text-violet-300" },
  { field: "cachedRead", label: "Cache read", tone: "text-amber-200" },
  { field: "cachedWrite", label: "Cache write", tone: "text-orange-300" },
];

export function TokenCards({ sid, usage, live, agentLabel }: { sid: Sid; usage: TokenUsage; live: TokenUsage | null; agentLabel: string }) {
  return (
    <div id={sid("chat-stats-tokens")} className="grid grid-cols-2 gap-1.5 @[22rem]:grid-cols-3">
      {CARDS.map(({ field, label, tone }) => {
        const value = usage[field];
        const delta = live?.[field] ?? null;
        const id = sid(`chat-stats-tokens-${field}`);
        const title = value === null ? `${label}: not reported by ${agentLabel}` : `${label}: ${formatExact(value)}${delta !== null ? `\nThis turn: ${formatExact(delta)}` : ""}`;
        return (
          <div
            id={id}
            key={field}
            title={title}
            className={cn("flex min-w-0 flex-col gap-0.5 rounded-md border border-zinc-800 bg-zinc-900/60 px-2 py-1.5", value === null && "opacity-50")}
          >
            <span id={`${id}-label`} className="truncate text-[10px] tracking-wide text-zinc-500 uppercase">
              {label}
            </span>
            <span id={`${id}-value`} className={cn("truncate text-base leading-5 font-semibold tabular-nums", value === null ? "text-zinc-500" : tone)}>
              {formatTokens(value)}
            </span>
            <span id={`${id}-delta`} className="h-3.5 truncate text-[10px] text-zinc-500 tabular-nums">
              {value === null ? "Not reported" : delta !== null && live ? `+${formatTokens(delta)} this turn` : ""}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function CostRow({ sid, total, last }: { sid: Sid; total: ChatCost | null; last: ChatCost | null }) {
  return (
    <div id={sid("chat-stats-cost")} className="mt-2 flex items-center gap-3 rounded-md border border-zinc-800 bg-zinc-900/60 px-2 py-1.5 text-xs">
      <div id={sid("chat-stats-cost-total")} className="flex min-w-0 flex-1 flex-col">
        <span id={sid("chat-stats-cost-total-label")} className="text-[10px] tracking-wide text-zinc-500 uppercase">
          Chat cost
        </span>
        <span id={sid("chat-stats-cost-total-value")} className={cn("font-semibold tabular-nums", total ? "text-zinc-100" : "text-zinc-500")}>
          {formatCost(total)}
        </span>
      </div>
      <div id={sid("chat-stats-cost-last")} className="flex min-w-0 flex-1 flex-col">
        <span id={sid("chat-stats-cost-last-label")} className="text-[10px] tracking-wide text-zinc-500 uppercase">
          Last turn
        </span>
        <span id={sid("chat-stats-cost-last-value")} className={cn("tabular-nums", last ? "text-zinc-300" : "text-zinc-500")}>
          {formatCost(last)}
        </span>
      </div>
    </div>
  );
}

export function ContextMeter({ sid, context }: { sid: Sid; context: ContextWindow | null }) {
  if (!context) {
    return (
      <p id={sid("chat-stats-context-empty")} className="flex items-center gap-1.5 text-xs text-zinc-500">
        <Gauge id={sid("chat-stats-context-empty-icon")} size={12} className="shrink-0" />
        The agent has not reported its context window yet.
      </p>
    );
  }
  const ratio = Math.min(1, context.used / context.size);
  const percent = Math.round(ratio * 1000) / 10;
  const tone = ratio >= 0.9 ? "bg-red-400" : ratio >= 0.75 ? "bg-amber-400" : "bg-sky-400";
  const text = ratio >= 0.9 ? "text-red-300" : ratio >= 0.75 ? "text-amber-300" : "text-zinc-300";
  return (
    <div id={sid("chat-stats-context-meter")} className="flex flex-col gap-1">
      <div id={sid("chat-stats-context-numbers")} className="flex items-baseline justify-between gap-2 text-xs tabular-nums">
        <span id={sid("chat-stats-context-used")} className={text} title={`${formatExact(context.used)} of ${formatExact(context.size)} tokens`}>
          {formatTokens(context.used)} / {formatTokens(context.size)}
        </span>
        <span id={sid("chat-stats-context-percent")} className={cn("font-semibold", text)}>
          {percent}%
        </span>
      </div>
      <div
        id={sid("chat-stats-context-bar")}
        role="meter"
        aria-label="Context window used"
        aria-valuemin={0}
        aria-valuemax={context.size}
        aria-valuenow={context.used}
        className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800"
      >
        <div id={sid("chat-stats-context-fill")} className={cn("h-full rounded-full transition-[width] duration-300", tone)} style={{ width: `${ratio * 100}%` }} />
      </div>
      <span id={sid("chat-stats-context-free")} className="text-[10px] text-zinc-500 tabular-nums">
        {formatTokens(Math.max(0, context.size - context.used))} tokens left
      </span>
    </div>
  );
}
