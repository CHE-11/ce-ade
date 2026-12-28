import { AlertCircle, CircleCheck, CircleDashed, FlaskConical, Loader2, RefreshCw } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import type { AgentServiceStatus } from "../../../../types/agents";
import { agentServiceStatus, stopAgentService } from "../../lib/agent-client";
import { builtinAgentLabel, DAEMON_AGENTS } from "../../lib/agent-models";
import { cn } from "../../lib/cn";
import { SettingsActions } from "../../lib/settings-window";
import { Button } from "../Button";
import { DaemonUpdateDialog } from "../Dialogs/DaemonUpdateDialog";
import { SettingsSwitch } from "./SettingsSwitch";

function describeService(status: AgentServiceStatus | null) {
  if (!status) return { label: "Checking...", tone: "text-zinc-400", Icon: CircleDashed };
  if (status.error) return { label: "Could not start", tone: "text-amber-300", Icon: AlertCircle };
  if (!status.running) return { label: "Idle", tone: "text-zinc-400", Icon: CircleDashed };
  const turns = status.turns === 1 ? "1 turn running" : `${status.turns} turns running`;
  return { label: status.turns ? turns : "Ready", tone: "text-emerald-400", Icon: CircleCheck };
}

/** Check, test, and configure ce-ade's agent runtime. */
export function AgentRuntimes({ keepRunning, disabled, onKeepRunning }: {
  keepRunning: boolean;
  disabled: boolean;
  onKeepRunning: (keep: boolean) => void;
}) {
  const send = useContext(SettingsActions);
  const [service, setService] = useState<AgentServiceStatus | null>(null);
  const [error, setError] = useState("");
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [confirmingUpdate, setConfirmingUpdate] = useState(false);
  const [busy, setBusy] = useState<"checkingService" | "stoppingService" | null>("checkingService");

  async function run(step: NonNullable<typeof busy>, action: () => Promise<void>) {
    setBusy(step);
    setError("");
    setConfirmingStop(false);
    try {
      await action();
    } catch (caught) {
      setError(String(caught));
    } finally {
      setBusy(null);
    }
  }

  const checkService = () => run("checkingService", async () => setService(await agentServiceStatus()));
  const stopService = () => run("stoppingService", async () => setService(await stopAgentService()));
  const openTester = () => send({ kind: "daemonTest" });

  useEffect(() => {
    void checkService();
  }, []);

  const daemonInfo = describeService(service);
  const DaemonIcon = daemonInfo.Icon;
  const daemonAgents = (service?.agents.length ? service.agents : DAEMON_AGENTS).map(builtinAgentLabel);
  const daemonAgentText = new Intl.ListFormat("en").format(daemonAgents);

  return (
    <section id="agent-runtimes" aria-labelledby="agent-runtimes-heading" className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
      <div id="agent-runtimes-header" className="px-3 py-2">
        <h3 id="agent-runtimes-heading" className="text-sm font-medium text-zinc-100">Agent runtime</h3>
        <p id="agent-runtimes-hint" className="mt-0.5 text-xs text-zinc-500">
          Chats run in ce-ade&apos;s background agent service.
        </p>
      </div>
      <div id="agent-runtime-daemon" className="flex w-full flex-wrap items-center justify-between gap-3 border-t border-zinc-800 px-3 py-3">
        <div id="agent-runtime-daemon-text" className="min-w-0 flex-1">
          <span id="agent-runtime-daemon-label" className="flex items-center gap-2 text-sm font-medium text-zinc-100">
            <img id="agent-runtime-daemon-icon" src="/icon.png" alt="" className="size-5 shrink-0" />
            ce-ade
          </span>
          <span id="agent-runtime-daemon-status" className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span id="agent-runtime-daemon-state" title={service?.error ?? undefined} className={cn("flex shrink-0 items-center gap-1.5 text-xs font-medium", daemonInfo.tone)}>
              <DaemonIcon id="agent-runtime-daemon-state-icon" size={13} className="shrink-0" />
              {daemonInfo.label}
            </span>
            <span id="agent-runtime-daemon-detail" className="min-w-0 text-[11px] text-zinc-500">
              {service?.running ? `v${service.version}, PID ${service.pid}. ` : ""}
              {daemonAgentText}.
              {service?.outdated ? (
                <span id="agent-runtime-daemon-outdated" className="ml-1.5 text-amber-300">
                  Daemon update available.
                </span>
              ) : null}
            </span>
          </span>
        </div>
        <div id="agent-runtime-daemon-actions" className="flex flex-wrap items-center gap-1.5">
          <Button id="agent-runtime-daemon-test" size="xs" variant="outline" type="button" title="Open the ce-ade runtime testing and diagnostics panel" onClick={openTester}>
            <FlaskConical id="agent-runtime-daemon-test-icon" size={12} />
            Test
          </Button>
          <Button id="agent-runtime-daemon-refresh" size="xs" variant="ghost" type="button" disabled={busy !== null} title="Check ce-ade runtime status" onClick={() => void checkService()}>
            {busy === "checkingService" ? <Loader2 id="agent-runtime-daemon-refresh-spinner" size={12} className="animate-spin" /> : <RefreshCw id="agent-runtime-daemon-refresh-icon" size={12} />}
            Check
          </Button>
          {service?.outdated && service.epoch && (
            <Button id="agent-runtime-daemon-update" size="xs" disabled={busy !== null} onClick={() => setConfirmingUpdate(true)}>
              Update
            </Button>
          )}
          {service?.running && (
            <Button
              id="agent-runtime-daemon-stop"
              size="xs"
              type="button"
              disabled={busy !== null}
              onClick={() => service.turns && !confirmingStop ? setConfirmingStop(true) : void stopService()}
              onBlur={() => setConfirmingStop(false)}
            >
              {busy === "stoppingService" ? "Stopping..." : confirmingStop ? `Stop ${service.turns === 1 ? "the running turn" : `${service.turns} running turns`}?` : "Stop"}
            </Button>
          )}
        </div>
      </div>
      {confirmingUpdate && service && (
        <DaemonUpdateDialog service={service} onClose={updated => {
          setConfirmingUpdate(false);
          if (updated) setService(updated);
          const refreshed = updated ? Promise.resolve() : checkService();
          void refreshed.then(() => requestAnimationFrame(() => {
            const action = document.getElementById("agent-runtime-daemon-update") ?? document.getElementById("agent-runtime-daemon-refresh");
            if (document.activeElement === document.body) action?.focus();
          }));
        }} />
      )}
      <label id="agent-service-keep" htmlFor="agent-service-keep-switch" className="flex cursor-pointer items-start gap-2 border-t border-zinc-800 px-3 py-2.5">
        <SettingsSwitch id="agent-service-keep-switch" className="mt-0.5" disabled={disabled} checked={keepRunning} onChange={event => onKeepRunning(event.target.checked)} />
        <span id="agent-service-keep-text" className="flex flex-col gap-0.5">
          <span id="agent-service-keep-title" className="text-sm text-zinc-100">Keep agents running after closing ce-ade</span>
          <span id="agent-service-keep-hint" className="text-xs text-zinc-500">Applies to the ce-ade runtime. Running turns continue, and requests for approval wait until you return. Off stops every agent with the window.</span>
        </span>
      </label>
      {(error || service?.error) && (
        <div id="agent-runtimes-error" role="alert" className="flex flex-wrap items-start justify-between gap-2 border-t border-zinc-800 px-3 py-2 text-xs text-red-300">
          <p id="agent-runtimes-error-text" className="min-w-0 flex-1 whitespace-pre-wrap">{error || service?.error}</p>
          {service?.error && (
            <Button id="agent-runtimes-error-test" size="xs" variant="ghost" type="button" onClick={openTester}>
              Open tester
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
