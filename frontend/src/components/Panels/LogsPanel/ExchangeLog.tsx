import { Combobox } from "@/components/Combobox";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "../../../lib/cn";
import { completionSummary, type CompletionExchange, type LogEntry } from "../../../lib/completion-log";

const colors = { info: "text-zinc-300", skip: "text-zinc-400", success: "text-emerald-400", error: "text-red-400" };

function CopyLogButton({ id, getMarkdown }: { id: string; getMarkdown: () => string }) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 1800);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(getMarkdown());
      setFeedback("Copied");
    } catch {
      setFeedback("Copy failed");
    }
  }

  const Icon = feedback === "Copied" ? Check : Copy;
  return (
    <button id={id} type="button" aria-label="Copy log as Markdown" onClick={copy}
      className={cn("inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 font-sans hover:bg-zinc-800",
        feedback === "Copied" ? "text-emerald-400" : feedback ? "text-red-400" : "text-zinc-400 hover:text-zinc-200")}>
      <Icon id={`${id}-icon`} size={12} aria-hidden="true" />
      <span id={`${id}-feedback`} aria-live="polite">{feedback || "Copy Markdown"}</span>
    </button>
  );
}

type LogKind = "completion" | "focus" | "worktree";
const logTitles: Record<LogKind, string> = { completion: "# Completion log", focus: "# Focus log", worktree: "# Tree name log" };

function ExchangeDetails({ id, exchange, summary, kind }: { kind: LogKind; id: string; exchange: CompletionExchange; summary: string }) {
  const prompt = JSON.parse(exchange.prompt);
  const subject = kind === "focus" ? `${prompt.length} items` : kind === "worktree" ? prompt.model : `${prompt.filename} · ${prompt.language}`;
  const metadata = `${subject} · ${exchange.maxOutputTokens} output tokens`;
  const sections: [string, string | undefined, string?][] = [
    ["Instructions", exchange.instructions],

    ["Raw response", exchange.response ?? exchange.outcome, exchange.response === undefined ? "Waiting for the model…" : "(empty)"],
  ];
  if (kind === "completion") sections.splice(1, 0, ["Before cursor", prompt.before], ["After cursor", prompt.after]);
  else sections.splice(1, 0, [kind === "focus" ? "Request items" : "Request", JSON.stringify(prompt, null, 2)]);
  if (exchange.removed) sections.push(["Text to remove", exchange.removed]);
  if (exchange.insertion !== undefined) {
    sections.push(["Editor suggestion", exchange.insertion, exchange.removed ? "Delete highlighted text" : "No usable edit"]);
  }
  function getMarkdown() {
    const blocks = [...sections, ["Raw request prompt", exchange.prompt, undefined] as const];
    return [logTitles[kind], summary, metadata, ...blocks.map(([title, value, placeholder]) => {
      const content = value || placeholder || "(empty)";
      const fenceLength = (content.match(/`+/g) ?? []).reduce((length, run) => Math.max(length, run.length + 1), 3);
      const fence = "`".repeat(fenceLength);
      return `## ${title}\n\n${fence}\n${content}\n${fence}`;
    })].join("\n\n");
  }
  return (
    <div id={id} className="my-2 ml-4 space-y-2 border-l border-zinc-700 pl-3">
      <div id={`${id}-meta-row`} className="flex flex-wrap items-center justify-between gap-2">
        <p id={`${id}-meta`} aria-label="Request metadata" className="break-all text-zinc-400">{metadata}</p>
        <CopyLogButton id={`${id}-copy`} getMarkdown={getMarkdown} />
      </div>
      {sections.map(([title, value, placeholder], index) => (
        <section id={`${id}-section-${index}`} key={title}>
          <h4 id={`${id}-heading-${index}`} className="font-sans font-medium text-zinc-400">{title}</h4>
          <pre id={`${id}-value-${index}`} aria-label={title} className="max-h-56 overflow-auto rounded bg-zinc-800/40 px-2 py-1 whitespace-pre-wrap break-all text-zinc-200">{value || placeholder || "(empty)"}</pre>
        </section>
      ))}
      <details id={`${id}-prompt`}>
        <summary id={`${id}-prompt-title`} className="min-h-6 cursor-pointer text-zinc-400">Raw request prompt</summary>
        <pre id={`${id}-prompt-value`} aria-label="Raw request prompt" className="max-h-56 overflow-auto whitespace-pre-wrap break-all text-zinc-200">{exchange.prompt}</pre>
      </details>
    </div>
  );
}

export function ExchangeLog({ scope, kind, entries, status, issue, empty, onClear }: {
  scope: string;
  kind: LogKind;
  entries: LogEntry[];
  status: string;
  issue: boolean;
  empty: string;
  onClear: () => void;
}) {
  const prefix = `${scope}${kind}-log`;
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [filter, setFilter] = useState("All");
  const metrics = kind === "completion" ? completionSummary(entries) : undefined;
  const visible = entries.filter(entry => filter === "All" || entry.stats?.mode === filter ||
    entry.stats?.state === filter || (filter === "Failed" && entry.level === "error") ||
    (filter === "Rejected" && (entry.stats?.state === "Dismissed" ||
      (entry.level === "skip" && !!entry.stats?.state))));
  const inspecting = entries.some(entry => entry.id === expanded);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node && follow.current && !inspecting) node.scrollTop = node.scrollHeight;
  }, [entries, inspecting]);
  return (
    <div id={prefix} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div id={`${prefix}-toolbar`} className="flex h-7 shrink-0 items-center gap-2 border-b border-zinc-800/60 px-3 text-[11px]">
        <span id={`${prefix}-status`} title={status} className={cn("flex-1 truncate", issue ? "text-amber-400" : "text-zinc-400")}>{status}</span>
        <button id={`${prefix}-clear`} type="button" aria-label={`Clear ${kind} log`} disabled={!entries.length} onClick={() => { follow.current = true; onClear(); }}
          className="rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40">Clear</button>
      </div>
      {metrics && <div id={scope + "completion-summary"} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-zinc-800 px-3 py-1 text-[11px] text-zinc-400">
        <span id={scope + "completion-median"}>Median to show {metrics.median === undefined ? "—" : metrics.median + " ms"}</span>
        <span id={scope + "completion-accepted"}>Accepted {metrics.accepted}/{metrics.shown}</span>
        <span id={scope + "completion-cached"}>Cache hits {metrics.cached}</span>
        <span id={scope + "completion-requests"}>Requests {metrics.requests}</span>
        <Combobox id={scope + "completion-filter"} aria-label="Filter completions" className="ml-auto w-28" value={filter} onValueChange={setFilter}>
          {["All", "Automatic", "Manual", "Accepted", "Rejected", "Cached", "Failed"].map(value =>
            <option id={`${scope}completion-filter-${value}`} key={value}>{value}</option>)}
        </Combobox>
      </div>}
      <div id={`${prefix}-scroll`} ref={scroller} className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[11px] leading-5 wrap-anywhere"
        onScroll={event => {
          const node = event.currentTarget;
          follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
        }}>
        {!visible.length && <p id={`${prefix}-empty`} className="text-zinc-400">{entries.length ? "No matching requests." : empty}</p>}
        {visible.map(entry => {
          const id = `${prefix}-line-${entry.id}`;
          const open = expanded === entry.id;
          const time = new Date(entry.time).toLocaleTimeString();
          const m = entry.stats;
          const timing = m && [m.state, m.partial && "Partial acceptance", m.shownMs !== undefined ? m.shownMs + " ms to show" :
            m.totalMs !== undefined && m.totalMs + " ms total"].filter(Boolean).join(" · ");
          const message = entry.message + (timing ? " · " + timing : "") + (entry.repeats > 1 ? ` ×${entry.repeats}` : "");
          const summary = (
            <>
              <time id={`${prefix}-time-${entry.id}`} className="mr-3 text-zinc-500">{time}</time>
              {message}
            </>
          );
          if (!entry.exchange) return <p id={id} key={entry.id} className={cn("pl-4", colors[entry.level])}>{summary}</p>;
          const outcome = entry.exchange.outcome ?? "Pending…";
          return (
            <div id={id} key={entry.id}>
              <button id={`${id}-toggle`} type="button" aria-expanded={open} aria-controls={open ? `${id}-details` : undefined}
                onClick={() => setExpanded(open ? null : entry.id)}
                className={cn("block w-full rounded text-left hover:bg-zinc-800/50", colors[entry.level])}>
                <span id={`${id}-arrow`} aria-hidden="true" className="inline-block w-4 text-zinc-400">{open ? "▾" : "▸"}</span>
                {summary} · {outcome}
              </button>
              {open && m && <p id={`${id}-timing`} className="pl-4 text-zinc-400">
                {entry.exchange.prompt.length} prompt chars · Delay {m.delayMs} ms · Rules {m.rulesMs} ms · Context {m.contextMs} ms · Setup {m.setupMs ?? "—"} ms · Generation {m.generationMs ?? "—"} ms · Processing {m.processingMs ?? "—"} ms
              </p>}
              {open && <ExchangeDetails kind={kind} id={`${id}-details`} exchange={entry.exchange} summary={`${time} · ${message} · ${outcome}`} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
