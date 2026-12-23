import { useAgents } from "../../lib/stores/agents";
import { AlertCircle, CircleCheck, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PaseoDaemonAction, PaseoDaemonStatus, PaseoInstallation, PaseoReport } from "../../../../types/git";
import { paseoDaemon, paseoDiagnostics, paseoInstallation } from "../../lib/git-client";
import { Button } from "../Button";


export function PaseoSettings({ copyCommand, copiedCmd, selected, select }: {
  selected: boolean;
  select: () => void;
  copyCommand: (command: string) => void;
  copiedCmd: string | null;
}) {
  const [installation, setInstallation] = useState<PaseoInstallation>();
  const compatible = !!installation?.version && installation.version === installation.sdkVersion;
  const installCommands = `npm install -g @getpaseo/cli@${installation?.sdkVersion}`;
  const [report, setReport] = useState<PaseoReport>();
  const [checking, setChecking] = useState<"cli" | "connection" | null>("cli");
  const [error, setError] = useState("");
  const [daemon, setDaemon] = useState<PaseoDaemonStatus>();
  const [daemonError, setDaemonError] = useState("");
  const pending = useRef<PaseoDaemonAction | null>(null);
  const generation = useRef(0);
  const [acting, setActing] = useState(false);
  const refresh = useCallback(async (action: PaseoDaemonAction) => {
    if (pending.current && (pending.current !== "status" || action === "status")) return;
    pending.current = action;
    const sequence = ++generation.current;
    if (action !== "status") {
      setActing(true);
      setReport(undefined);
      setDaemonError("");
    }
    try {
      const result = await paseoDaemon(action, useAgents.getState().project);
      if (sequence === generation.current) setDaemon(result);
    } catch (cause) {
      if (sequence === generation.current) setDaemonError(String(cause));
    } finally {
      if (sequence === generation.current) {
        pending.current = null;
        setActing(false);
      }
    }
  }, []);
  useEffect(() => {
    void refresh("status");
    const timer = setInterval(() => void refresh("status"), 3000);
    return () => clearInterval(timer);
  }, [refresh]);
  const inactive = daemon?.state === "stopped" || daemon?.state === "failed";
  const check = useCallback(async (kind: "cli" | "connection") => {
    setChecking(kind);
    setError("");
    setReport(undefined);
    try {
      if (kind === "cli") {
        setInstallation(undefined);
        setInstallation(await paseoInstallation());
      }
      else setReport(await paseoDiagnostics());
    } catch (cause) {
      setError(String(cause));
    } finally {
      setChecking(null);
    }
  }, []);

  useEffect(() => {
    void check("cli");
  }, [check]);

  return (
    <section id="paseo-installation" aria-labelledby="paseo-label" className="flex w-full flex-wrap items-center gap-2 px-3 py-3">
      <div id="paseo-runtime-text" className="min-w-0 flex-1 basis-48">
        <h4 id="paseo-label" className="flex items-center gap-2 text-sm font-medium text-zinc-100">
          <input id="paseo-radio" type="radio" name="agent-runtime" value="paseo" aria-label="Paseo" aria-describedby="paseo-availability" checked={selected} onChange={select} className="size-3.5 shrink-0 accent-sky-500" />
          <span id="paseo-icon" aria-hidden="true" className="size-5 shrink-0 bg-current [mask:url('/paseo.svg')_left_center/auto_100%_no-repeat]" />
          Paseo
        </h4>
        <div id="paseo-status" role="status" className="mt-1 ml-5.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 break-words text-xs text-zinc-400">
          {installation?.version ? (
            <span id="paseo-installed" className="flex flex-wrap items-center gap-1.5 font-medium">
              {compatible ? <CircleCheck size={13} className="text-emerald-400" aria-hidden="true" /> : <AlertCircle size={13} className="text-amber-300" aria-hidden="true" />}
              <span id="paseo-installed-label" className="sr-only">CLI installed </span>
              CLI {installation.version} · SDK {installation.sdkVersion}
            </span>
          ) : (
            <span id="paseo-missing" className="flex items-center gap-1.5 font-medium text-amber-300">
              <AlertCircle size={13} aria-hidden="true" />
              {checking === "cli" ? "Checking…" : installation ? "CLI not found" : "Check failed"}
            </span>
          )}
          {installation?.path && <span id="paseo-path" title={installation.path} className="min-w-0 truncate font-mono text-[11px] text-zinc-500">{installation.path}</span>}
          {installation?.version && !compatible && (
            <span id="paseo-mismatch" className="basis-full text-amber-300">
              Connection test unavailable. Keep your CLI and recheck after updating ce-ade to a build with SDK {installation.version}.
            </span>
          )}
          <span id="paseo-availability" className="basis-full">Select for new single-project Codex text chats. Existing chats keep their runtime.</span>
          {checking === "connection" && "Checking Codex with a temporary local daemon…"}
          {error && <span id="paseo-error" className="basis-full break-all text-amber-300">{error}</span>}
          {report && <div id="paseo-report" className="mt-1 break-all">
            Daemon {report.version} responded and stopped. Codex models · {report.models.join(", ")}.
            Provider modes · {report.modes.join(", ")}.
          </div>}
        </div>
      </div>
      {daemon && (compatible || !inactive) && (
        <div id="paseo-daemon" className="order-last ml-5.5 flex min-w-0 basis-full flex-wrap items-center gap-2 text-xs text-zinc-400">
          <span id="paseo-daemon-state" role="status">{selected ? "Chat daemon" : "Managed daemon"} · {daemon.state}</span>
          {inactive ? (
            <Button id="paseo-start" type="button" size="xs" variant="outline" disabled={acting || !!checking}
              title="Run a local daemon until you stop it or exit ce-ade" onClick={() => void refresh("start")}>Start daemon</Button>
          ) : (
            <>
              <Button id="paseo-stop" type="button" size="xs" variant="outline" disabled={acting || daemon.state === "stopping"}
                onClick={() => void refresh("stop")}>Stop daemon</Button>
              {(daemon.state === "unavailable" || daemon.state === "connected") &&
                <Button id="paseo-reconnect" type="button" size="xs" variant="ghost" disabled={acting}
                  onClick={() => void refresh("reconnect")}>Reconnect</Button>}
            </>
          )}
          {daemon.catalog && <span id="paseo-daemon-models" className="min-w-0 basis-full break-words">Codex models · {daemon.catalog.models.join(", ")}</span>}
          {daemon.error && <span id="paseo-daemon-failure" role="alert" className="basis-full text-amber-300">{daemon.error}</span>}
        </div>
      )}
      {daemonError && <span id="paseo-daemon-error" role="alert" className="basis-full text-xs text-amber-300">{daemonError}</span>}
      {compatible && inactive &&
        <Button id="paseo-connect" type="button" size="xs" disabled={!!checking} onClick={() => void check("connection")}
          title="Start a temporary local daemon, list Codex models and stop it. No prompt is sent.">
          {checking === "connection" ? "Testing…" : "Test connection"}
        </Button>}
      <Button id="paseo-check" type="button" size="xs" variant="ghost" disabled={!!checking} title="Re-check Paseo installation" onClick={() => void check("cli")}>
        {checking === "cli" ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
        Check
      </Button>
      {installation && !installation.version && (
        <div id="paseo-setup" className="ml-5.5 flex min-w-0 basis-full flex-wrap items-center gap-2">
          <div id="paseo-instructions" className="min-w-0 flex-1 basis-56 text-xs text-zinc-400">
            Connection testing requires Node.js 22+ and Paseo CLI {installation.sdkVersion}. ce-ade includes the SDK. Restart ce-ade after installation.
            <code id="paseo-commands" className="mt-1 block select-text font-mono whitespace-pre-wrap break-all text-zinc-200">{installCommands}</code>
          </div>
          <Button id="paseo-copy" type="button" size="xs" variant="outline" onClick={() => copyCommand(installCommands)}>
            {copiedCmd === installCommands ? "Copied" : "Copy command"}
          </Button>
        </div>
      )}
    </section>
  );
}
