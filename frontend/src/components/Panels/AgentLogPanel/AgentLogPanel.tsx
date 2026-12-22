import { useLayoutEffect, useRef } from "react";
import { cn } from "../../../lib/cn";
import { useAgents } from "../../../lib/stores/agents";
import { domId } from "../../../lib/tree";

function turnHeading(turnId: string) {
  if (turnId.startsWith("acpx-")) return `── acpx ${turnId.slice("acpx-".length)}`;
  if (turnId.startsWith("git-")) return `── git ${turnId.slice(-8)}`;
  return `── turn ${turnId.slice(-8)}`;
}

/** Commands ce-ade sends to acpx, plus acpx stderr and replies, newest at the bottom. */
export function AgentLogPanel() {
  const logs = useAgents((state) => state.logs);
  const scrollRef = useRef<HTMLDivElement>(null);
  const turns = Object.entries(logs);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [logs]);

  return (
    <div id="agent-log" data-text-find="" className="flex min-h-0 flex-1 flex-col">
      <div id="agent-log-toolbar" className="flex h-7 shrink-0 items-center justify-end border-b border-zinc-800/60 px-2">
        <button
          id="agent-log-clear"
          type="button"
          disabled={turns.length === 0}
          onClick={() => useAgents.getState().clearLogs()}
          className="rounded px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
        >
          Clear
        </button>
      </div>
      <div id="agent-log-scroll" ref={scrollRef} className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[11px] leading-5">
        {turns.length === 0 ? (
          <p id="agent-log-empty" className="text-zinc-600">
            Commands and prompts sent to acpx appear here, with acpx's replies and stderr.
          </p>
        ) : (
          turns.map(([turnId, lines]) => (
            <section id={domId("agent-log-turn", turnId)} key={turnId} className="mb-2">
              <p id={domId("agent-log-turn-title", turnId)} className="text-zinc-600">
                {turnHeading(turnId)}
              </p>
              {lines.map((log, index) => (
                <p
                  id={domId("agent-log-line", `${turnId}-${index}`)}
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
