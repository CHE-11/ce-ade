import { useLayoutEffect, useMemo, useRef } from "react";
import type { AgentLog } from "../../../../../types/agents";
import { filterRuntimeLogs } from "../../../lib/agent/runtime-logs";
import { RUNTIME_LABELS } from "../../../lib/agent-models";
import { cn } from "../../../lib/cn";
import { useAgents } from "../../../lib/stores/agents";
import { domId } from "../../../lib/tree";

function turnHeading(turnId: string) {
  if (turnId.startsWith("acpx-")) return `── acpx ${turnId.slice("acpx-".length)}`;
  if (turnId.startsWith("git-")) return `── git ${turnId.slice(-8)}`;
  return `── turn ${turnId.slice(-8)}`;
}

/** Agent runtime activity, newest at the bottom. */
export function AgentLogPanelView({ scope, runtime }: { scope: string; runtime: AgentLog["runtime"] }) {
  const prefix = scope + (runtime === "acpx" ? "agent-log" : `${runtime}-log`);
  const label = RUNTIME_LABELS[runtime];
  const logs = useAgents(state => state.logs);
  const scrollRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const turns = useMemo(() => Object.entries(filterRuntimeLogs(logs, runtime, "show")), [logs, runtime]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller && follow.current) scroller.scrollTop = scroller.scrollHeight;
  }, [turns]);

  return (
    <div id={prefix} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div id={prefix + "-toolbar"} className="flex h-7 shrink-0 items-center justify-between border-b border-zinc-800/60 px-3 text-[11px] text-zinc-400">
        <span id={prefix + "-status"} className="truncate">{label} runtime</span>
        <button
          id={prefix + "-clear"}
          type="button"
          aria-label={`Clear ${label} log`}
          disabled={turns.length === 0}
          onClick={() => { follow.current = true; useAgents.getState().clearLogs(runtime); }}
          className="rounded px-1.5 py-0.5 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
        >
          Clear
        </button>
      </div>
      <div id={prefix + "-scroll"} ref={scrollRef} className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[11px] leading-5"
        onScroll={event => {
          const node = event.currentTarget;
          follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
        }}>
        {turns.length === 0 ? (
          <p id={prefix + "-empty"} className="text-zinc-400">
            {label} activity and errors will appear here.
          </p>
        ) : (
          turns.map(([turnId, lines]) => (
            <section id={domId(prefix + "-turn", turnId)} key={turnId} className="mb-2">
              <p id={domId(prefix + "-turn-title", turnId)} className="text-zinc-500">
                {turnHeading(turnId)}
              </p>
              {lines.map((log, index) => (
                <p
                  id={domId(prefix + "-line", `${turnId}-${index}`)}
                  key={index}
                  className={cn(
                    "break-all whitespace-pre-wrap",
                    log.stream === "sent" ? "text-emerald-300/90" : log.stream === "stderr" ? "text-amber-200/80" : log.stream === "ce-ade" ? "text-sky-300/80" : "text-zinc-400",
                  )}
                >
                  {log.line}
                </p>
              ))}
            </section>
          ))
        )}
      </div>
    </div>
  );
}
