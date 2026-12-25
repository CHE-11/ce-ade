import { AlertCircle, CircleCheck, CircleDashed, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { AgentServiceStatus } from "../../../../types/agents";
import { agentServiceStatus, stopAgentService } from "../../lib/agent-client";
import { builtinAgentLabel } from "../../lib/agent-models";
import { cn } from "../../lib/cn";
import { Button } from "../Button";
import { SettingsSwitch } from "./SettingsSwitch";

function describe(status: AgentServiceStatus | null) {
  if (!status) return { label: "Checking...", tone: "text-zinc-400", Icon: CircleDashed };
  if (status.error) return { label: "Could not start", tone: "text-amber-300", Icon: AlertCircle };
  if (!status.running) return { label: "Idle", tone: "text-zinc-400", Icon: CircleDashed };
  const turns = status.turns === 1 ? "1 turn running" : `${status.turns} turns running`;
  return { label: status.turns ? turns : "Ready", tone: "text-emerald-400", Icon: CircleCheck };
}

/** ce-ade's own agent process: whether it runs, and what happens to it when the window closes. */
export function AgentService({ keepRunning, disabled, onKeepRunning }: {
  keepRunning: boolean;
  disabled: boolean;
  onKeepRunning: (keep: boolean) => void;
}) {
  const [status, setStatus] = useState<AgentServiceStatus | null>(null);
  const [busy, setBusy] = useState<"checking" | "stopping" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");

  async function run(step: NonNullable<typeof busy>, action: () => Promise<AgentServiceStatus>) {
    setBusy(step);
    setError("");
    setConfirming(false);
    try {
      setStatus(await action());
    } catch (caught) {
      setError(String(caught));
    } finally {
      setBusy(null);
    }
  }
  useEffect(() => { void run("checking", agentServiceStatus); }, []);

  const { label, tone, Icon } = describe(status);
  return (
    <section id="agent-service" aria-labelledby="agent-service-heading" className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
      <div id="agent-service-header" className="flex flex-wrap items-start justify-between gap-3 px-3 py-2">
        <div id="agent-service-text" className="min-w-0 flex-1">
          <h3 id="agent-service-heading" className="text-sm font-medium text-zinc-100">Agent service</h3>
          <p id="agent-service-hint" className="mt-0.5 text-xs text-zinc-500">
            Runs {status ? new Intl.ListFormat("en").format(status.agents.map(builtinAgentLabel)) : "agents"} outside this window. It starts with your first message and stops when it has nothing to do.
          </p>
          <p id="agent-service-status" role="status" className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span id="agent-service-state" className={cn("flex items-center gap-1.5 font-medium", tone)}>
              <Icon id="agent-service-state-icon" size={13} className="shrink-0" />
              {label}
            </span>
            {status?.running && <span id="agent-service-version" className="text-[11px] text-zinc-500">v{status.version}, process {status.pid}</span>}
            {status?.outdated && <span id="agent-service-outdated" className="text-[11px] text-amber-300">From another build. It updates when its turns end, or when you stop it.</span>}
          </p>
        </div>
        <div id="agent-service-actions" className="flex shrink-0 items-center gap-1.5">
          <Button id="agent-service-refresh" size="xs" variant="ghost" type="button" disabled={busy !== null} title="Check the agent service" onClick={() => void run("checking", agentServiceStatus)}>
            {busy === "checking" ? <Loader2 id="agent-service-refresh-spinner" size={12} className="animate-spin" /> : <RefreshCw id="agent-service-refresh-icon" size={12} />}
            Check
          </Button>
          {status?.running && (
            <Button id="agent-service-stop" size="xs" type="button" disabled={busy !== null}
              // Stopping ends work in every project, so running turns need a second click.
              onClick={() => status.turns && !confirming ? setConfirming(true) : void run("stopping", stopAgentService)}
              onBlur={() => setConfirming(false)}>
              {busy === "stopping" ? "Stopping..." : confirming ? `Stop ${status.turns === 1 ? "the running turn" : `${status.turns} running turns`}?` : "Stop"}
            </Button>
          )}
        </div>
      </div>
      <label id="agent-service-keep" htmlFor="agent-service-keep-switch" className="flex cursor-pointer items-start gap-2 border-t border-zinc-800 px-3 py-2.5">
        <SettingsSwitch id="agent-service-keep-switch" className="mt-0.5" disabled={disabled} checked={keepRunning} onChange={event => onKeepRunning(event.target.checked)} />
        <span id="agent-service-keep-text" className="flex flex-col gap-0.5">
          <span id="agent-service-keep-title" className="text-sm text-zinc-100">Keep agents running after closing ce-ade</span>
          <span id="agent-service-keep-hint" className="text-xs text-zinc-500">Running turns continue, and requests for approval wait until you return. Off stops every agent with the window.</span>
        </span>
      </label>
      {(error || status?.error) && (
        <p id="agent-service-error" role="alert" className="border-t border-zinc-800 px-3 py-2 text-xs whitespace-pre-wrap text-red-300">
          {error || status?.error}
        </p>
      )}
    </section>
  );
}
