import { useState } from "react";
import type { PaseoInstallation, PaseoReport } from "../../../../types/git";
import { paseoDiagnostics, paseoInstallation } from "../../lib/git-client";
import { Button } from "../Button";

export function PaseoSettings() {
  const [installation, setInstallation] = useState<PaseoInstallation>();
  const [report, setReport] = useState<PaseoReport>();
  const [checking, setChecking] = useState<"cli" | "connection" | null>(null);
  const [error, setError] = useState("");
  async function check(kind: "cli" | "connection") {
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
  }
  return (
    <div id="paseo-installation" className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-3 py-2">
      <div className="min-w-0 flex-1 basis-48">
        <div className="text-xs font-medium">Paseo CLI</div>
        <div role="status" className="break-words text-xs text-zinc-400">
          {checking === "connection" ? "Starting an isolated local daemon and checking Codex…" : error || (installation
            ? installation.version
              ? `CLI ${installation.version} · SDK ${installation.sdkVersion}`
              : "CLI unavailable. Install @getpaseo/cli@0.22.1 and check your PATH."
            : "Check the optional CLI without starting a daemon.")}
          {report && <div id="paseo-report" className="mt-1 break-all">
            Daemon {report.version} responded and stopped. Codex models · {report.models.join(", ")}.
            Provider modes · {report.modes.join(", ")}.
          </div>}
        </div>
        {installation?.path && <div className="break-all text-xs text-zinc-400">{installation.path}</div>}
      </div>
      <Button id="paseo-check" size="sm" disabled={!!checking} onClick={() => void check("cli")}>
        {checking === "cli" ? "Checking…" : "Check installation"}
      </Button>
      {installation?.version && installation.version === installation.sdkVersion &&
        <Button id="paseo-connect" size="sm" disabled={!!checking} onClick={() => void check("connection")}
          title="Start a temporary local daemon, list Codex models and stop it. No prompt is sent.">
          {checking === "connection" ? "Testing…" : "Test connection"}
        </Button>}
      <p className="basis-full text-xs text-zinc-400">
        {installation?.version && installation.version !== installation.sdkVersion && "Install the matching CLI version to test the connection. "}
        Paseo chat and comparisons are disabled because project isolation failed. Chats use ACPX.
      </p>
    </div>
  );
}
