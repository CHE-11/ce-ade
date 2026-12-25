import { AlertCircle, CircleCheck, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { PaseoStatus } from "../../../../types/agents";
import type { AgentSettings } from "../../../../types/git";
import { installPaseo, paseoStatus } from "../../lib/agent-client";
import { builtinAgentLabel, PASEO_AGENTS } from "../../lib/agent-models";
import { cn } from "../../lib/cn";
import { setAgentRuntime } from "../../lib/git-client";
import { useAgents } from "../../lib/stores/agents";
import { useSettings } from "../../lib/stores/settings";
import { Button } from "../Button";

type Runtime = AgentSettings["chatRuntime"];

function RuntimeRow({ id, icon, name, value, selected, disabled, ready, status, statusTitle, detail, onSelect, children }: {
  id: string;
  icon: string;
  name: string;
  value: Runtime;
  selected: boolean;
  disabled: boolean;
  ready: boolean;
  status: string;
  statusTitle?: string;
  detail: ReactNode;
  onSelect: (runtime: Runtime) => void;
  children: ReactNode;
}) {
  const StatusIcon = ready ? CircleCheck : AlertCircle;
  return (
    <div id={id} className={cn("flex w-full items-center justify-between gap-3 px-3 py-3", selected && "bg-sky-500/10")}>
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
            <span id={`${id}-state`} title={statusTitle} className={cn("flex shrink-0 items-center gap-1.5 text-xs font-medium", ready ? "text-emerald-400" : "text-amber-300")}>
              <StatusIcon id={`${id}-state-icon`} size={13} className="shrink-0" />
              {status}
            </span>
            {detail}
          </span>
        </span>
      </label>
      {children}
    </div>
  );
}

/** The one place to pick, check and install the runtime behind new chats. Choices save immediately. */
export function AgentRuntimes() {
  const acpx = useAgents((state) => state.runtime);
  const acpxLoading = useAgents((state) => state.runtimeLoading);
  const selected = useSettings((state) => state.agents.chatRuntime);
  const [paseo, setPaseo] = useState<PaseoStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"checking" | "installing" | "saving" | null>("checking");

  async function run(step: NonNullable<typeof busy>, action: () => Promise<void>) {
    setBusy(step);
    setError("");
    try {
      await action();
    } catch (caught) {
      setError(String(caught));
    } finally {
      setBusy(null);
    }
  }
  const check = () => run("checking", async () => setPaseo(await paseoStatus()));
  const install = () => run("installing", async () => setPaseo(await installPaseo()));
  const select = (next: Runtime) => void run("saving", async () => {
    await setAgentRuntime(next);
    useSettings.setState((state) => ({ agents: { ...state.agents, chatRuntime: next } }));
  });
  useEffect(() => { void check(); }, []);

  const installing = busy === "installing";
  const missing = paseo !== null && !paseo.installed;
  const paseoState = installing ? "Installing..." : missing ? "Not installed" : paseo ? `v${paseo.version}` : busy === "checking" ? "Checking..." : "Not ready";
  const detailClass = "min-w-0 text-[11px] text-zinc-500";
  return (
    <section id="agent-runtimes" aria-labelledby="agent-runtimes-heading" className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
      <div id="agent-runtimes-header" className="px-3 py-2">
        <h3 id="agent-runtimes-heading" className="text-sm font-medium text-zinc-100">Agent runtime</h3>
        <p id="agent-runtimes-hint" className="mt-0.5 text-xs text-zinc-500">
          Runs providers that the agent service does not run yet. Saved chats stay on the runtime they started with. Cheap, Swarm and providers that Paseo cannot run always use ACPX. Changes save immediately.
        </p>
      </div>
      <div id="agent-runtimes-list" role="radiogroup" aria-labelledby="agent-runtimes-heading" aria-describedby="agent-runtimes-hint" className="divide-y divide-zinc-800 border-t border-zinc-800">
        <RuntimeRow
          id="agent-runtime-paseo"
          icon="/paseo.svg"
          name="Paseo (beta)"
          value="paseo"
          selected={selected === "paseo"}
          // Without an install, new chats could not start.
          disabled={busy === "installing" || busy === "saving" || (!paseo?.installed && selected !== "paseo")}
          ready={paseo?.installed === true}
          status={paseoState}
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
            <Button id="agent-runtime-paseo-refresh" size="xs" variant="ghost" type="button" disabled={busy !== null} title="Re-check Paseo installation" onClick={() => void check()}>
              {busy === "checking" ? <Loader2 id="agent-runtime-paseo-refresh-spinner" size={12} className="animate-spin" /> : <RefreshCw id="agent-runtime-paseo-refresh-icon" size={12} />}
              Check
            </Button>
          )}
        </RuntimeRow>
        <RuntimeRow
          id="agent-providers-runtime"
          icon="/acpx.svg"
          name="ACPX"
          value="acpx"
          selected={selected === "acpx"}
          disabled={busy === "installing" || busy === "saving"}
          ready={acpx?.ready === true}
          status={acpx?.ready ? (acpx.acpxVersion ? `v${acpx.acpxVersion}` : "Ready") : acpx ? "Not ready" : "Checking..."}
          statusTitle={acpx?.message ?? undefined}
          detail={
            <span id="agent-providers-runtime-path" className={cn(detailClass, "truncate font-mono")} title={acpx?.acpxPath ?? acpx?.message ?? undefined}>
              {acpx?.acpxPath?.trim() || acpx?.message || "Path not found"}
            </span>
          }
          onSelect={select}
        >
          <Button
            id="agent-providers-runtime-refresh"
            size="xs"
            variant="ghost"
            type="button"
            disabled={acpxLoading}
            title="Re-check acpx installation"
            onClick={() => void useAgents.getState().refreshRuntime()}
          >
            {acpxLoading ? <Loader2 id="agent-providers-runtime-refresh-spinner" size={12} className="animate-spin" /> : <RefreshCw id="agent-providers-runtime-refresh-icon" size={12} />}
            Check
          </Button>
        </RuntimeRow>
      </div>
      {error && <p id="agent-runtimes-error" role="alert" className="border-t border-zinc-800 px-3 py-2 text-xs text-red-300">{error}</p>}
    </section>
  );
}
