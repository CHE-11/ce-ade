import { useEffect, useState } from "react";
import { Check, ChevronRight, Circle, CircleAlert, CircleCheck, Clock, FileDiff, GitBranch, ListChecks, LoaderCircle, Network, RotateCcw, Target } from "lucide-react";
import type { OrchestratorAction, OrchestratorRun, OrchestratorTask } from "../../../../../types/git";
import type { AgentSession } from "../../../../../types/agents";
import { revealInExplorer } from "../../../lib/git-client";
import { activeRun } from "../../../lib/orchestrator";
import { useAgents } from "../../../lib/stores/agents";
import { Button } from "../../Button";
import { AgentMarkdown } from "../AgentMarkdown";

type Props = {
  id: string;
  project: string;
  run: OrchestratorRun;
  previous?: boolean;
  open: (chat: AgentSession) => void;
  control?: (action: OrchestratorAction) => void;
};

function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function TaskControls({ id, run, task, control }: Pick<Props, "id" | "run" | "control"> & { task: OrchestratorTask }) {
  if (!control) return null;
  if (activeRun(run) && ["running", "waiting", "queued"].includes(task.state)) return <Button id={`${id}-stop`} size="xs" variant="ghost" onClick={() => control({ action: "stop", task: task.assignment.id })}>Stop</Button>;
  if ((run.phase === "failed" || run.phase === "running") && ["failed", "stopped"].includes(task.state) && task.attempts.length < 3) return <Button id={`${id}-retry`} size="xs" onClick={() => control({ action: "retry", task: task.assignment.id, confirmed: true })}>Retry</Button>;
  return null;
}

type Detail = "assignments" | "changes" | "checks" | "goal";

export function OrchestratorRunCard({ id, project, run, previous, open, control }: Props) {
  const active = activeRun(run);
  const [expanded, setExpanded] = useState(!previous);
  const [detail, setDetail] = useState<Detail | null>();
  const [time, setTime] = useState(Date.now);
  const questions = useAgents(s => s.pendingQuestions);
  const approvals = useAgents(s => s.pendingPermissions);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setTime(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  const done = run.tasks.filter(t => t.state === "reviewed").length;
  const retired = run.tasks.filter(t => t.state === "retired").length;
  const required = run.tasks.length - retired;
  const tree = run.integration;
  const usage = Object.values(run.usage);
  const input = usage.reduce((n, u) => n + (u.inputTokens ?? 0), 0);
  const output = usage.reduce((n, u) => n + (u.outputTokens ?? 0), 0);
  const cost = usage.length && usage.every(u => typeof u.totalCostUsd === "number") ? usage.reduce((n, u) => n + u.totalCostUsd!, 0) : null;
  const phase = run.phase === "integrated" ? "Completed and integrated" : run.phase === "blocked" ? "Completed, awaiting integration" : run.phase;
  const partial = ["failed", "cancelled", "interrupted"].includes(run.phase);
  const tone = partial || run.phase === "blocked" ? "text-amber-400" : active ? "text-sky-400" : "text-emerald-400";
  const running = run.tasks.filter(t => t.state === "running").length;
  const Status = partial || run.phase === "blocked" ? CircleAlert : active ? Network : CircleCheck;
  const selected = detail === undefined && (active || partial || retired > 0) ? "assignments" : detail;
  const attention = new Map<string, string>();
  for (const p of Object.values(approvals)) if (p.turnId) attention.set(p.turnId, "Approval");
  for (const q of Object.values(questions)) if (q.turnId) attention.set(q.turnId, "Question");
  const waiting = run.tasks.filter(t => attention.has(t.attempts.at(-1)?.turn ?? "")).length;
  const changes = tree || run.tasks.some(t => t.attempts.at(-1)?.tree.diff);
  const disclosure = (key: Detail, label: string, Icon: typeof ListChecks) => (
    <button type="button" id={`${id}-${key}`} aria-expanded={selected === key} aria-controls={`${id}-panel`}
      onClick={() => setDetail(selected === key ? null : key)}
      className="flex min-w-0 items-center gap-1.5 rounded px-2 py-1 text-left text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 aria-expanded:bg-zinc-800 aria-expanded:text-zinc-100">
      <Icon aria-hidden size={14} className="shrink-0"/>{label}
      <ChevronRight aria-hidden size={12} className={`shrink-0 text-zinc-400 ${selected === key ? "rotate-90" : ""}`}/>
    </button>
  );
  return <section id={id} aria-labelledby={`${id}-phase`} className="orchestrator-controls @container min-w-0 rounded-lg border border-zinc-700/70 bg-zinc-950/30 text-zinc-300">
    <div className={`flex items-center gap-2 px-2 py-1.5 ${active ? "sticky top-0 z-10 rounded-t-lg bg-zinc-900" : ""}`}>
      <button id={`${id}-toggle`} type="button" aria-expanded={expanded} title={run.goal} onClick={() => setExpanded(!expanded)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-1 text-left hover:bg-zinc-800">
        <Status aria-hidden size={16} className={`shrink-0 ${tone}`}/>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-3">
            <span id={`${id}-phase`} role="status" className={`mr-auto font-semibold first-letter:uppercase ${tone}`}>{phase}</span>
            {!!required && <span className="tabular-nums">{done} of {required} reviewed</span>}
            {!!retired && <span className="text-zinc-400">{retired} retired</span>}
            {waiting > 0 && <span className="text-amber-400">{waiting} awaiting input</span>}
            {active && <span className="text-zinc-400 tabular-nums">{running > 0 && `${running} running · `}{elapsed(time - run.startedAt)}</span>}
          </span>
          {previous && <span className="block truncate text-zinc-400">{run.goal}</span>}
        </span>
        <ChevronRight size={14} className={`shrink-0 ${expanded ? "rotate-90" : ""}`}/>
      </button>
      {active && control && <Button id={`${id}-stop`} size="xs" onClick={() => control({ action: "stop" })}>Stop all</Button>}
    </div>
    {expanded && <>
    {active && required > 0 && <div role="progressbar" aria-label="Reviewed assignments" aria-valuenow={done} aria-valuemin={0} aria-valuemax={required} className="mx-4 mb-2 h-1 overflow-hidden rounded-full bg-zinc-800">
      <div className="h-full bg-sky-500" style={{width: `${100 * done / required}%`}}/>
    </div>}
    {run.phase === "integrated" && tree && <p className="px-4 pb-3">Verified <code>{tree.commit.slice(0, 10)}</code> with {run.checks.join(", ")} and fast-forwarded <code>{run.branch}</code>.</p>}
    {(run.detail || partial || run.phase === "blocked") && <div className="flex flex-wrap items-center gap-3 px-4 pb-3">
      <div className="min-w-0 flex-[1_1_20rem] space-y-1">
        {partial && <p>{done} of {required} required assignments reviewed. Integration not confirmed.</p>}
        {(run.detail || run.phase === "blocked") && <p className="whitespace-pre-wrap">{run.detail || "Integration not confirmed. Inspect the retained work before retrying."}</p>}
      </div>
      {run.phase === "interrupted" && control && <Button id={`${id}-inspect`} size="sm" onClick={() => control({action:"reconcile"})}>Check daemon and worktrees</Button>}
      {run.phase === "failed" && run.review && run.rounds < 24 && control && <Button id={`${id}-resume`} size="sm" onClick={() => control({ action:"resume", confirmed:true })}>Resume review</Button>}
      {run.phase === "blocked" && control && <Button id={`${id}-integrate`} size="sm" onClick={() => control({ action: "integrate", confirmed: true })}><RotateCcw size={13} aria-hidden/>Retry integration</Button>}
    </div>}
    {run.conflicts.map((path, i) => <div key={path} className="px-4 pb-3 text-amber-400">Retained merge checkout · {path} <Button id={`${id}-conflict-${i}`} size="xs" onClick={() => void revealInExplorer(path).catch(e => useAgents.getState().showNotice(String(e)))}>Open worktree</Button></div>)}
    {run.summary && <div className="space-y-1.5 border-t border-zinc-800 px-4 py-3">
      <h3 className="font-semibold text-zinc-100">Run summary</h3>
      <AgentMarkdown id={`${id}-summary`} source={run.summary} project={project} copyCodeBlocks renderMermaid />
    </div>}
    <div role="group" aria-label="Run details" className="grid grid-cols-1 gap-1 border-t border-zinc-800 px-2 py-1.5 @min-[26em]:grid-cols-2 @min-[46em]:flex @min-[46em]:flex-wrap">
      {!!run.tasks.length && disclosure("assignments", `Assignments (${run.tasks.length})`, ListChecks)}
      {changes && disclosure("changes", "View changes", FileDiff)}
      {!!(tree || run.review || run.tasks.length) && disclosure("checks", "Worktrees and checks", GitBranch)}
      {disclosure("goal", run.notes.length ? `Goal and instructions (${run.notes.length})` : "Goal", Target)}
    </div>
    <div id={`${id}-panel`} className="min-w-0 space-y-1 px-4 pb-3 empty:hidden">
    {selected === "assignments" && run.tasks.map(task => {
      const a = task.assignment;
      const attempt = task.attempts.at(-1);
      const failed = task.state === "failed" || task.state === "stopped";
      const request = attempt && attention.get(attempt.turn);
      const Icon = failed || request ? CircleAlert : task.state === "reviewed" ? Check : task.state === "running" ? LoaderCircle : task.state === "waiting" ? Clock : Circle;
      const label = request ?? (task.state === "running" && attempt ? `Running · ${elapsed(time - attempt.startedAt)}` : task.state);
      const color = request || failed ? "text-amber-400" : task.state === "reviewed" ? "text-emerald-400" : task.state === "running" ? "text-sky-400" : "text-zinc-400";
      const key = `${id}-task-${a.id}`;
      return <div key={key} className="space-y-1">
        <div className="flex items-center gap-1">
          <button id={key} type="button" disabled={!attempt} title={`${a.objective}\n${a.acceptance}\n${a.model} · ${a.thinking ?? "Default"}`} onClick={() => attempt && open(attempt.chat)}
            className="flex min-w-0 flex-1 items-center gap-2 rounded p-1 text-left enabled:hover:bg-zinc-800 focus-visible:ring-1 focus-visible:ring-sky-400">
            <Icon size={14} className={`shrink-0 ${color} ${task.state === "running" && !request ? "motion-safe:animate-spin" : ""}`}/>
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
              <span className="min-w-0 flex-[1_1_10rem] text-zinc-200">{a.title}</span>
              <span className={`tabular-nums first-letter:uppercase ${task.state === "reviewed" ? "text-zinc-400" : color}`}>{label}</span>
            </span>
          </button>
          <TaskControls id={key} task={task} run={run} control={control}/>
        </div>
        {task.state === "waiting" && <p className="pl-6 text-zinc-400">After {a.after.join(", ")}</p>}
        {failed && <p className="break-words pl-6 text-amber-400">{attempt?.result}</p>}
        {task.state === "retired" && <p className="break-words pl-6 text-zinc-400">Not included: {task.retirement}</p>}
        {task.attempts.slice(0,-1).map((prev, i) => <button id={`${key}-attempt-${i}`} key={prev.turn} type="button" className="pl-6 text-sky-400 underline" onClick={() => open(prev.chat)}>Attempt {i+1}</button>)}
      </div>;
    })}
    {selected === "goal" && <>
      <p className="whitespace-pre-wrap">{run.goal}</p>
      {run.notes.map((note, i) => <p key={i} className="mt-1 whitespace-pre-wrap">Instruction: {note}</p>)}
    </>}
    {selected === "changes" && <>
      {tree && <><p className="font-medium">Combined changes · <code>{tree.commit.slice(0, 10)}</code></p>
        <pre className="overflow-auto py-2">{tree.diff}{"\n"}{tree.checks.join("\n")}</pre></>}
      {run.tasks.map(t => t.attempts.at(-1)?.tree.diff && <div key={t.assignment.id}>
        <p className="font-medium">{t.assignment.title}</p>
        <pre className="overflow-auto py-2">{t.attempts.at(-1)?.tree.diff}</pre>
      </div>)}
    </>}
    {selected === "checks" && <>
      {[tree, run.review, ...run.corrections, ...run.tasks.flatMap(t => t.attempts.map(a => a.tree))].map(t => t && <div key={t.name} className="my-1 break-all text-zinc-400">
        {t.path} · {t.commit?.slice(0, 10) || "Uncommitted"}
        {t.checks.map((check, i) => <p key={i}>{check}</p>)}
        {run.cleaned.includes(t.name) ? " · Removed" : <div className="flex flex-wrap gap-1">
          <Button id={`${id}-open-${t.name.replaceAll("/", "-")}`} size="xs" title={t.path} onClick={() => void revealInExplorer(t.path).catch(e => useAgents.getState().showNotice(String(e)))}>Open worktree</Button>
          {control && run.phase === "integrated" && (t === tree || t === run.review || run.tasks.some(task => task.state === "reviewed" && task.attempts.at(-1)?.tree === t)) && <Button id={`${id}-remove-${t.name.replaceAll("/", "-")}`} size="xs" variant="ghost" onClick={() => control({action:"cleanup", run:run.id, branch:t.name})}>Remove checkout</Button>}
        </div>}
      </div>)}
    </>}
    </div>
    {(input + output > 0 || cost !== null) && <p className="border-t border-zinc-800 px-4 py-2 text-zinc-400 tabular-nums">Reported usage · {input.toLocaleString()} input · {output.toLocaleString()} output tokens{cost !== null && ` · $${cost.toFixed(4)}`}</p>}
    </>}
  </section>;
}
