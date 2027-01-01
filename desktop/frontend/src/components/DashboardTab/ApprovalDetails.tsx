import { Check, CircleHelp, Copy, Loader2, Sparkles, TriangleAlert, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AgentMarkdown } from "../Agent/AgentMarkdown";
import { cn } from "../../lib/cn";
import { requestRisks } from "../../lib/command-risks";
import { relativeTo } from "../../lib/paths";
import { editHunks, editsEveryMatch, type EditHunk, type PermissionPreview } from "../../lib/permission-preview";
import type { AgentPermissionRequest } from "../../lib/stores/agents";
import { forgetCheck, type ApprovalCheck } from "./dashboard-state";
import { IconButton } from "./DashboardParts";

const LONG_LINES = 12;

function CopyButton({ id, text }: { id: string; text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 1500);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <IconButton
      id={id}
      label={state === "copied" ? "Copied" : state === "failed" ? "Could not copy" : "Copy"}
      icon={state === "copied" ? Check : state === "failed" ? X : Copy}
      className="size-6"
      onClick={() => void navigator.clipboard.writeText(text).then(() => setState("copied"), () => setState("failed"))}
    />
  );
}

/** Technical text in full. Long text scrolls and says how long it is, so nothing below the fold goes unnoticed. */
function CodeBlock({ id, text }: { id: string; text: string }) {
  const lines = text.split("\n").length;
  return (
    <div id={id} className="relative rounded-md bg-zinc-900">
      <pre
        id={`${id}-text`}
        className="max-h-72 overflow-auto py-2.5 pr-10 pl-3 font-mono text-xs leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap text-zinc-100 select-text"
      >{text}</pre>
      <div id={`${id}-tools`} className="absolute top-1.5 right-1.5 rounded-md bg-zinc-900"><CopyButton id={`${id}-copy`} text={text} /></div>
      {lines > LONG_LINES ? <p id={`${id}-lines`} className="border-t border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-400">{lines} lines. Scroll to read all of them.</p> : null}
    </div>
  );
}

function DiffBlock({ id, hunks }: { id: string; hunks: EditHunk[] }) {
  const rows = hunks.flatMap(({ removed, added }, hunk) => {
    const lines = (text: string, sign: "−" | "+") => text === "" ? [] : text.replace(/\n$/, "").split("\n").map((line) => ({ hunk, sign, line }));
    return [...lines(removed, "−"), ...lines(added, "+")];
  });
  const removed = rows.filter((row) => row.sign === "−").length;
  return (
    <div id={id} className="overflow-hidden rounded-md bg-zinc-900">
      <p id={`${id}-summary`} className="flex items-center gap-2 border-b border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-400 tabular-nums">
        <span id={`${id}-added`} className="text-emerald-300">+{rows.length - removed}</span>
        <span id={`${id}-removed`} className="text-red-300">−{removed}</span>
        {rows.length > LONG_LINES ? <span id={`${id}-scroll`}>Scroll to read every line.</span> : null}
      </p>
      <div id={`${id}-lines`} className="max-h-72 overflow-auto py-1 font-mono text-xs leading-5 select-text">
        {rows.map((row, index) => (
          <div
            id={`${id}-line-${index}`}
            key={index}
            className={cn("flex", row.sign === "+" ? "bg-emerald-500/10" : "bg-red-500/10", index > 0 && rows[index - 1].hunk !== row.hunk && "mt-2")}
          >
            <span id={`${id}-line-${index}-sign`} aria-label={row.sign === "+" ? "Added" : "Removed"} className="w-7 shrink-0 text-center text-zinc-400 select-none">{row.sign}</span>
            <code id={`${id}-line-${index}-text`} className="min-w-0 flex-1 pr-3 [overflow-wrap:anywhere] whitespace-pre-wrap text-zinc-200">{row.line || " "}</code>
          </div>
        ))}
      </div>
    </div>
  );
}

const VERDICTS = {
  safe: { icon: Check, label: "The AI thinks this is safe", tone: "text-emerald-300" },
  unsafe: { icon: TriangleAlert, label: "The AI thinks this is unsafe", tone: "text-red-300" },
  unclear: { icon: CircleHelp, label: "The AI is not sure", tone: "text-amber-200" },
} as const;

function CheckResult({ id, requestId, check }: { id: string; requestId: string; check: ApprovalCheck }) {
  if (check.status === "busy") {
    return (
      <p id={id} role="status" className="flex items-center gap-1.5 text-xs text-zinc-400">
        <Loader2 id={`${id}-icon`} size={13} className="motion-safe:animate-spin" /> Checking the command and the scripts it calls…
      </p>
    );
  }
  if (check.status === "error") return <p id={id} role="alert" className="text-xs [overflow-wrap:anywhere] text-red-300">{check.message}</p>;
  const verdict = check.verdict ? VERDICTS[check.verdict] : { icon: Sparkles, label: "AI review", tone: "text-zinc-200" };
  const Icon = verdict.icon;
  return (
    <section id={id} aria-label="AI review" className="border-l-2 border-zinc-700 pl-3">
      <div id={`${id}-header`} className="flex items-center gap-1.5">
        <Icon id={`${id}-icon`} size={14} className={cn("shrink-0", verdict.tone)} />
        <p id={`${id}-verdict`} role="status" className={cn("text-xs font-medium", verdict.tone)}>{verdict.label}</p>
        <span id={`${id}-model`} className="min-w-0 truncate text-[11px] text-zinc-500">{check.model.split("/").at(-1)}. It can be wrong.</span>
        <IconButton id={`${id}-close`} label="Hide the AI review" icon={X} className="ml-auto size-6" onClick={() => forgetCheck(requestId)} />
      </div>
      <div id={`${id}-text`} className="max-h-60 overflow-auto text-xs select-text">
        <AgentMarkdown id={`${id}-markdown`} source={check.text} project={null} />
      </div>
    </section>
  );
}

type Props = {
  id: string;
  request: AgentPermissionRequest;
  preview: PermissionPreview;
  check: ApprovalCheck | undefined;
};

/** What a request wants to do: the whole command or edit, where it runs, why it asked and what stands out. */
export function ApprovalDetails({ id, request, preview, check }: Props) {
  const project = request.project ?? null;
  const hunks = useMemo(() => preview.kind === "edit" ? editHunks(request) : [], [preview.kind, request]);
  const risks = useMemo(() => requestRisks(preview, project), [preview, project]);
  const inside = project && preview.cwd ? relativeTo(project, preview.cwd) : null;
  const place = preview.cwd && inside !== "" ? inside ?? preview.cwd : null;
  const path = preview.path && project ? relativeTo(project, preview.path) || preview.path : preview.path;
  const flagged = Boolean(request.reason?.trim());
  const reason = preview.reason && preview.reason !== preview.detail ? preview.reason : null;
  const everyMatch = hunks.length > 0 && editsEveryMatch(request);
  return (
    <div id={id} className="space-y-2">
      {hunks.length ? (
        <>
          <p id={`${id}-path`} className="font-mono text-xs [overflow-wrap:anywhere] text-zinc-200 select-text">{path ?? preview.detail}</p>
          <DiffBlock id={`${id}-diff`} hunks={hunks} />
        </>
      ) : <CodeBlock id={`${id}-command`} text={preview.detail || "The agent did not say what it wants to do."} />}
      {place || reason || everyMatch ? (
        <p id={`${id}-context`} className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-400">
          {place ? <span id={`${id}-place`} className="[overflow-wrap:anywhere]">Runs in <span id={`${id}-folder`} className="font-mono text-zinc-300 select-text">{place}</span></span> : null}
          {reason ? <span id={`${id}-reason`} className="[overflow-wrap:anywhere]">{flagged ? `Flagged by ${reason}` : reason}</span> : null}
          {everyMatch ? <span id={`${id}-every`}>Changes every match in the file</span> : null}
        </p>
      ) : null}
      {risks.length ? (
        <ul id={`${id}-risks`} aria-label="What stands out" title="Found by matching the text of the request. It can miss things." className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {risks.map((note) => (
            <li id={`${id}-risk-${note.id}`} key={note.id} className={cn("flex items-center gap-1.5", note.severe ? "text-red-300" : "text-amber-200")}>
              <TriangleAlert id={`${id}-risk-${note.id}-icon`} size={12} className="shrink-0" />
              {note.label}
            </li>
          ))}
        </ul>
      ) : null}
      {preview.full ? (
        <details id={`${id}-full`} open={preview.kind === "edit" && !hunks.length} className="text-xs">
          <summary id={`${id}-full-toggle`} className="w-fit cursor-pointer rounded text-zinc-400 hover:text-zinc-200 focus-visible:outline-1 focus-visible:outline-sky-500">Full request</summary>
          <pre id={`${id}-full-text`} className="mt-1.5 max-h-60 overflow-auto rounded-md bg-zinc-900 px-3 py-2.5 font-mono text-[11px] leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap text-zinc-300 select-text">{preview.full}</pre>
        </details>
      ) : null}
      {check ? <CheckResult id={`${id}-check`} requestId={request.requestId} check={check} /> : null}
    </div>
  );
}
