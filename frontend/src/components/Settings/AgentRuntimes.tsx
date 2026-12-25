import { AlertCircle, CircleCheck, CircleDashed, FlaskConical, Loader2, RefreshCw } from "lucide-react";
import { useContext, useEffect, useState, type ReactNode } from "react";
import type { AgentServiceStatus, PaseoStatus } from "../../../../types/agents";
import type { AgentSettings } from "../../../../types/git";
import { agentServiceStatus, installPaseo, paseoStatus, stopAgentService } from "../../lib/agent-client";
import { builtinAgentLabel, DAEMON_AGENTS, PASEO_AGENTS } from "../../lib/agent-models";
import { cn } from "../../lib/cn";
import { setAgentRuntime } from "../../lib/git-client";
import { SettingsActions } from "../../lib/settings-window";
import { useSettings } from "../../lib/stores/settings";
import { Button } from "../Button";
import { SettingsSwitch } from "./SettingsSwitch";

type Runtime = AgentSettings["chatRuntime"];

function RuntimeRow({ id, icon, name, value, selected, disabled, tone, status, statusTitle, Icon, detail, onSelect, children }: {
  id: string;
  icon: string;
  name: string;
  value: Runtime;
  selected: boolean;
  disabled: boolean;
  tone: string;
  status: string;
  statusTitle?: string;
  Icon: typeof CircleCheck;
  detail: ReactNode;
  onSelect: (runtime: Runtime) => void;
  children: ReactNode;
}) {
  return (
    <div id={id} className={cn("flex w-full flex-wrap items-center justify-between gap-3 px-3 py-3", selected && "bg-sky-500/10")}>
      <label id={`${id}-choice`} htmlFor={`${id}-radio`} className={cn("flex min-w-0 flex-1 items-start gap-2.5", disabled ? "cursor-default" : "cursor-pointer")}>
        <input
          id={`${id}-radio`}
          type="radio"
          name="agent-runtime"
          value={value}
          checked={selected}
          disabled={disabled}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-status`}
          onChange={() => onSelect(value)}
          className="mt-1 shrink-0 accent-sky-500"
        />
        <span id={`${id}-text`} className="min-w-0 flex-1">
          <span id={`${id}-label`} className="flex items-center gap-2 text-sm font-medium text-zinc-100">
            <img id={`${id}-icon`} src={icon} alt="" className="size-5 shrink-0" />
            {name}
          </span>
          <span id={`${id}-status`} className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span id={`${id}-state`} title={statusTitle} className={cn("flex shrink-0 items-center gap-1.5 text-xs font-medium", tone)}>
              <Icon id={`${id}-state-icon`} size={13} className="shrink-0" />
              {status}
            </span>
            {detail}
          </span>
        </span>
      </label>
      <div id={`${id}-actions`} className="flex shrink-0 items-center gap-1.5">
        {children}
      </div>
    </div>
  );
}

function describeService(status: AgentServiceStatus | null) {
  if (!status) return { label: "Checking...", tone: "text-zinc-400", Icon: CircleDashed };
  if (status.error) return { label: "Could not start", tone: "text-amber-300", Icon: AlertCircle };
  if (!status.running) return { label: "Idle", tone: "text-zinc-400", Icon: CircleDashed };
  const turns = status.turns === 1 ? "1 turn running" : `${status.turns} turns running`;
  return { label: status.turns ? turns : "Ready", tone: "text-emerald-400", Icon: CircleCheck };
}

/** The one place to pick, check, test, and configure the runtime behind new chats. Choices save immediately. */
export function AgentRuntimes({ keepRunning, disabled, onKeepRunning }: {
  keepRunning: boolean;
  disabled: boolean;
  onKeepRunning: (keep: boolean) => void;
}) {
  const send = useContext(SettingsActions);
  const selected = useSettings((state) => state.agents.chatRuntime);
  const [service, setService] = useState<AgentServiceStatus | null>(null);
  const [paseo, setPaseo] = useState<PaseoStatus | null>(null);
  const [error, setError] = useState("");
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [busy, setBusy] = useState<"checking" | "checkingService" | "stoppingService" | "installing" | "saving" | null>("checking");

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
  const checkPaseo = () => run("checking", async () => setPaseo(await paseoStatus()));
  const install = () => run("installing", async () => setPaseo(await installPaseo()));
  const select = (next: Runtime) => void run("saving", async () => {
    await setAgentRuntime(next);
    useSettings.setState((state) => ({ agents: { ...state.agents, chatRuntime: next } }));
  });
  const openTester = () => send({ kind: "daemonTest" });

  useEffect(() => {
    void (async () => {
      setBusy("checking");
      setError("");
      try {
        const [nextService, nextPaseo] = await Promise.all([agentServiceStatus(), paseoStatus()]);
        setService(nextService);
        setPaseo(nextPaseo);
      } catch (caught) {
        setError(String(caught));
      } finally {
        setBusy(null);
      }
    })();
  }, []);

  const installing = busy === "installing";
  const missing = paseo !== null && !paseo.installed;
  const paseoState = installing ? "Installing..." : missing ? "Not installed" : paseo ? `v${paseo.version}` : busy === "checking" ? "Checking..." : "Not ready";
  const daemonInfo = describeService(service);
  const daemonAgents = (service?.agents.length ? service.agents : DAEMON_AGENTS).map(builtinAgentLabel);
  const daemonAgentText = new Intl.ListFormat("en").format(daemonAgents);
  const detailClass = "min-w-0 text-[11px] text-zinc-500";
  const savingOrInstalling = busy === "installing" || busy === "saving";

  return (
    <section id="agent-runtimes" aria-labelledby="agent-runtimes-heading" className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
      <div id="agent-runtimes-header" className="px-3 py-2">
        <h3 id="agent-runtimes-heading" className="text-sm font-medium text-zinc-100">Agent runtime</h3>
        <p id="agent-runtimes-hint" className="mt-0.5 text-xs text-zinc-500">
          Choose which runtime runs new chats. Saved chats stay on the runtime they started with. Changes save immediately.
        </p>
      </div>
      <div id="agent-runtimes-list" role="radiogroup" aria-labelledby="agent-runtimes-heading" aria-describedby="agent-runtimes-hint" className="divide-y divide-zinc-800 border-t border-zinc-800">
        <RuntimeRow
          id="agent-runtime-daemon"
          icon="/icon.png"
          name="ce-ade"
          value="daemon"
          selected={selected === "daemon"}
          disabled={savingOrInstalling}
          tone={daemonInfo.tone}
          status={daemonInfo.label}
          statusTitle={service?.error ?? undefined}
          Icon={daemonInfo.Icon}
          detail={
            <span id="agent-runtime-daemon-detail" className={detailClass}>
              {service?.running ? `v${service.version}, PID ${service.pid}. ` : ""}
              {daemonAgentText}. Other providers use Paseo.
              {service?.outdated ? (
                <span id="agent-runtime-daemon-outdated" className="ml-1.5 text-amber-300">
                  From another build. Updates when idle, or stop it.
                </span>
              ) : null}
            </span>
          }
          onSelect={select}
        >
          <Button id="agent-runtime-daemon-test" size="xs" variant="outline" type="button" title="Open the ce-ade runtime testing and diagnostics panel" onClick={openTester}>
            <FlaskConical id="agent-runtime-daemon-test-icon" size={12} />
            Test
          </Button>
          <Button id="agent-runtime-daemon-refresh" size="xs" variant="ghost" type="button" disabled={busy !== null} title="Check ce-ade runtime status" onClick={() => void checkService()}>
            {busy === "checkingService" ? <Loader2 id="agent-runtime-daemon-refresh-spinner" size={12} className="animate-spin" /> : <RefreshCw id="agent-runtime-daemon-refresh-icon" size={12} />}
            Check
          </Button>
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
        </RuntimeRow>
        <RuntimeRow
          id="agent-runtime-paseo"
          icon="/paseo.svg"
          name="Paseo (beta)"
          value="paseo"
          selected={selected === "paseo"}
          disabled={savingOrInstalling || (!paseo?.installed && selected !== "paseo")}
          tone={paseo?.installed ? "text-emerald-400" : "text-amber-300"}
          status={paseoState}
          Icon={paseo?.installed ? CircleCheck : AlertCircle}
          detail={
            <span id="agent-runtime-paseo-detail" className={detailClass}>
              {installing ? "This can take a few minutes." : missing ? "Installs into ce-ade's own data folder with npm. Uses about 650 MB." : `${PASEO_AGENTS.map(builtinAgentLabel).join(", ")}. Separate from Paseo Desktop.`}
            </span>
          }
          onSelect={select}
        >
          {missing || installing ? (
            <Button id="agent-runtime-paseo-install" size="xs" type="button" disabled={busy !== null} onClick={() => void install()}>
              {installing && <Loader2 id="agent-runtime-paseo-install-spinner" size={12} className="animate-spin" />}
              {installing ? "Installing..." : "Install"}
            </Button>
          ) : (
            <Button id="agent-runtime-paseo-refresh" size="xs" variant="ghost" type="button" disabled={busy !== null} title="Re-check Paseo installation" onClick={() => void checkPaseo()}>
              {busy === "checking" ? <Loader2 id="agent-runtime-paseo-refresh-spinner" size={12} className="animate-spin" /> : <RefreshCw id="agent-runtime-paseo-refresh-icon" size={12} />}
              Check
            </Button>
          )}
        </RuntimeRow>
      </div>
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
