import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  X,
  XCircle,
} from "lucide-react";
import { memo, useState } from "react";
import { cn } from "../../lib/cn";
import { buildValidationFixPrompt } from "../../lib/agent/validation-policy";
import { fileName } from "../../lib/paths";
import { sessionKey, useAgents } from "../../lib/stores/agents";
import { useEditor } from "../../lib/stores/editor";
import { useWorkspace } from "../../lib/stores/workspace";

type Props = {
  scope: string;
  project: string;
  agent: string;
  sessionName: string;
};

export const AgentValidationBanner = memo(function AgentValidationBanner({ scope, project, agent, sessionName }: Props) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const sKey = sessionKey(agent, sessionName);
  const verification = useWorkspace((state) => state.verifications[sKey]);
  const [expanded, setExpanded] = useState(false);
  const [openOutputs, setOpenOutputs] = useState<Record<string, boolean>>({});

  if (!verification || verification.status === "idle") return null;

  const isRunning = verification.status === "running";
  const isVerified = verification.status === "verified";
  const isFailed = verification.status === "failed";

  const tone = isRunning
    ? "border-sky-500/35 bg-sky-500/5 text-sky-100"
    : isVerified
      ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-100"
      : isFailed
        ? "border-red-500/35 bg-red-500/5 text-red-100"
        : "border-amber-500/30 bg-amber-500/5 text-amber-100";

  const Icon = isRunning
    ? Loader2
    : isVerified
      ? ShieldCheck
      : isFailed
        ? ShieldAlert
        : AlertCircle;

  const showDetails = isFailed || verification.status === "inconclusive" || expanded;

  const askAgentToFix = () => {
    const agents = useAgents.getState();
    if (!agents.project) return;
    const prompt = buildValidationFixPrompt(verification);
    agents.send(prompt, {
      agent,
      session: sessionName,
      workMode: "agent",
      context: [],
      media: [],
      validationAttempt: verification.attempt + 1,
    });
    useWorkspace.getState().clearVerification(sKey);
  };

  return (
    <div id={sid("agent-validation-banner")} role="status" className={cn("mx-2 mb-1.5 shrink-0 rounded-md border px-2.5 py-1.5 text-xs", tone)}>
      <div id={sid("agent-validation-header")} className="flex items-center gap-1.5">
        <Icon size={13} className={cn("shrink-0", isRunning && "animate-spin text-sky-400", isVerified && "text-emerald-400", isFailed && "text-red-400")} />
        <button
          id={sid("agent-validation-toggle")}
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <span className="font-medium">
            {isVerified ? "Verified" : isRunning ? "Validating" : isFailed ? "Validation failed" : "Validation"}
          </span>
          <span className="truncate text-[11px] opacity-80">{verification.summary}</span>
          {verification.attempt > 0 ? (
            <span className="rounded bg-zinc-900/80 px-1 text-[10px] text-zinc-300">
              retry {verification.attempt}/{verification.maxRetries}
            </span>
          ) : null}
          {!isRunning && verification.durationMs > 0 ? (
            <span className="text-[10px] opacity-60 tabular-nums">{(verification.durationMs / 1000).toFixed(1)}s</span>
          ) : null}
        </button>

        {isRunning ? (
          <button
            id={sid("agent-validation-cancel")}
            type="button"
            onClick={() => void useWorkspace.getState().cancelChecks(sKey)}
            className="flex items-center gap-1 rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-200 hover:bg-zinc-700"
          >
            <Square size={9} fill="currentColor" />
            Cancel
          </button>
        ) : (
          <>
            {isFailed || verification.status === "inconclusive" ? (
              <button
                id={sid("agent-validation-fix")}
                type="button"
                onClick={askAgentToFix}
                className="flex items-center gap-1 rounded bg-sky-600 px-1.5 py-0.5 text-[11px] font-medium text-white hover:bg-sky-500"
              >
                <Sparkles size={10} />
                Ask agent to fix
              </button>
            ) : null}
            <button
              id={sid("agent-validation-rerun")}
              type="button"
              onClick={() => void useWorkspace.getState().runChecks(project, sKey, { editedFiles: verification.editedFiles })}
              title="Re-run validation checks"
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800/80"
            >
              <RotateCcw size={10} />
              Re-run
            </button>
            <button
              id={sid("agent-validation-dismiss")}
              type="button"
              aria-label="Dismiss validation banner"
              onClick={() => useWorkspace.getState().clearVerification(sKey)}
              className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-100"
            >
              <X size={12} />
            </button>
          </>
        )}
      </div>

      {showDetails && verification.checks.length > 0 ? (
        <div id={sid("agent-validation-checks")} className="mt-1.5 flex flex-col gap-1 border-t border-zinc-800/60 pt-1.5">
          {verification.checks.map((check) => {
            const hasOutput = Boolean(check.output.trim());
            const outputOpen = openOutputs[check.id] ?? check.status === "failed";
            return (
              <div key={check.id} className="rounded border border-zinc-800/80 bg-zinc-950/70 px-2 py-1 text-[11px]">
                <div className="flex items-center gap-1.5">
                  {check.status === "passed" ? (
                    <CheckCircle2 size={11} className="shrink-0 text-emerald-400" />
                  ) : check.status === "running" ? (
                    <Loader2 size={11} className="shrink-0 animate-spin text-sky-400" />
                  ) : check.status === "failed" ? (
                    <XCircle size={11} className="shrink-0 text-red-400" />
                  ) : (
                    <AlertCircle size={11} className="shrink-0 text-amber-400" />
                  )}
                  <span className="font-medium text-zinc-200">{check.name}</span>
                  <code className="min-w-0 flex-1 truncate font-mono text-[10px] text-zinc-500">{check.command}</code>
                  {check.diagnosticCount > 0 ? (
                    <span className="rounded bg-red-500/15 px-1 text-[10px] text-red-300 tabular-nums">
                      {check.diagnosticCount} errors
                    </span>
                  ) : null}
                  {check.durationMs > 0 ? (
                    <span className="text-[10px] text-zinc-500 tabular-nums">{(check.durationMs / 1000).toFixed(1)}s</span>
                  ) : null}
                  {hasOutput ? (
                    <button
                      type="button"
                      onClick={() => setOpenOutputs((cur) => ({ ...cur, [check.id]: !outputOpen }))}
                      className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    >
                      {outputOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                    </button>
                  ) : null}
                </div>
                {hasOutput && outputOpen ? (
                  <pre className="mt-1 max-h-40 overflow-auto rounded bg-zinc-950 p-1.5 font-mono text-[10px] whitespace-pre-wrap text-zinc-300">
                    {check.output.split(/\r?\n/).slice(-40).join("\n")}
                  </pre>
                ) : null}
              </div>
            );
          })}
          {verification.newLspErrors.length > 0 ? (
            <div className="mt-0.5 flex flex-col gap-0.5 rounded border border-red-500/25 bg-red-500/5 px-2 py-1 text-[11px]">
              <span className="font-medium text-red-300">
                New editor diagnostics ({verification.newLspErrors.length})
              </span>
              {verification.newLspErrors.slice(0, 6).map((err, idx) => (
                <button
                  key={`${err.path}:${err.line}:${idx}`}
                  type="button"
                  onClick={() => useEditor.getState().openFile(err.path, { line: err.line, column: err.column })}
                  className="truncate text-left font-mono text-[10px] text-red-200 hover:underline"
                >
                  {fileName(err.path)}:{err.line}:{err.column} — {err.message}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});
