import { AlertCircle, CircleCheck, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { PaseoInstallation, PaseoReport } from "../../../../types/git";
import { paseoDiagnostics, paseoInstallation } from "../../lib/git-client";
import { Button } from "../Button";

const installCommands = "npm install -g @getpaseo/cli\npnpm add @getpaseo/client";

export function PaseoSettings({ copyCommand, copiedCmd }: {
  copyCommand: (command: string) => void;
  copiedCmd: string | null;
}) {
  const [installation, setInstallation] = useState<PaseoInstallation>();
  const [report, setReport] = useState<PaseoReport>();
  const [checking, setChecking] = useState<"cli" | "connection" | null>("cli");
  const [error, setError] = useState("");
  const check = useCallback(async (kind: "cli" | "connection") => {
    setChecking(kind);
    setError("");
    setReport(undefined);
    try {
      if (kind === "cli") setInstallation(await paseoInstallation());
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
          <input id="paseo-radio" type="radio" name="agent-runtime" value="paseo" title="Paseo not available at this time" aria-label="Paseo" aria-describedby="paseo-availability" disabled className="size-3.5 shrink-0 cursor-not-allowed opacity-50" />
          <span id="paseo-icon" aria-hidden="true" className="size-5 shrink-0 bg-current [mask:url('/paseo.svg')_left_center/auto_100%_no-repeat]" />
          Paseo
        </h4>
        <div id="paseo-status" role="status" className="mt-1 ml-5.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 break-words text-xs text-zinc-400">
          {installation?.version ? (
            <span id="paseo-installed" className="flex shrink-0 items-center gap-1.5 font-medium text-emerald-400">
              <CircleCheck size={13} aria-hidden="true" />
              <span id="paseo-installed-label" className="sr-only">CLI installed </span>
              v{installation.version}
            </span>
          ) : (
            <span id="paseo-missing" className="flex items-center gap-1.5 font-medium text-amber-300">
              <AlertCircle size={13} aria-hidden="true" />
              {checking === "cli" ? "Checking…" : installation ? "CLI not found" : "Check failed"}
            </span>
          )}
          {installation?.path && <span id="paseo-path" title={installation.path} className="min-w-0 truncate font-mono text-[11px] text-zinc-500">{installation.path}</span>}
          {checking === "connection" && "Starting an isolated local daemon and checking Codex…"}
          {error && <span id="paseo-error" className="basis-full break-all text-amber-300">{error}</span>}
          {report && <div id="paseo-report" className="mt-1 break-all">
            Daemon {report.version} responded and stopped. Codex models · {report.models.join(", ")}.
            Provider modes · {report.modes.join(", ")}.
          </div>}
        </div>
      </div>
      {installation?.version && installation.version === installation.sdkVersion &&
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
            Run both commands from the project root to install Paseo.
            <code id="paseo-commands" className="mt-1 block select-text font-mono whitespace-pre-wrap break-all text-zinc-200">{installCommands}</code>
          </div>
          <Button id="paseo-copy" type="button" size="xs" variant="outline" onClick={() => copyCommand(installCommands)}>
            {copiedCmd === installCommands ? "Copied" : "Copy commands"}
          </Button>
        </div>
      )}
    </section>
  );
}
