import { Combobox } from "@/components/Combobox";
import { Button } from "../Button";
import { SettingsSwitch } from "./SettingsSwitch";
import { useState } from "react";
import type { FreeHandSetup, FreeHandTarget } from "../../../../types/git";
import { freeHandSetup } from "../../lib/git-client";
import { useAgents } from "../../lib/stores/agents";

const blank = { distro: "", acpx: "", freehand: "", model: "", provider: "" };
const fields = ["freehand", "acpx", "provider", "model"] as const;
const inputClass =
  "h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";

export function FreeHandSettings({ isEnabled, onEnabledChange }: {
  isEnabled: (agent: string) => boolean;
  onEnabledChange: (agent: string, enabled: boolean) => void;
}) {
  const [setup, setSetup] = useState<FreeHandSetup>();
  const [target, setTarget] = useState<FreeHandTarget>(blank);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const agent = `freehand-wsl-${target.distro.toLowerCase()}`;
  const configured = setup?.targets.some(item => item.distro === target.distro);
  const available = setup?.distributions.includes(target.distro);
  const names = [...new Set([...(setup?.distributions ?? []), ...(setup?.targets.map(item => item.distro) ?? [])])];
  function select(data: FreeHandSetup, distro: string) {
    setTarget(data.targets.find((item) => item.distro === distro) ?? { ...blank, distro });
    setMessage("");
  }
  async function refresh(save: boolean, disconnect = false) {
    setBusy(true);
    setMessage("");
    try {
      const data = await freeHandSetup(save ? target : null, disconnect ? target.distro : null, target.distro || null);
      setSetup(data);
      const selected = data.distributions.includes(target.distro) || data.targets.some(t => t.distro === target.distro)
        ? target.distro : data.distributions[0] ?? data.targets[0]?.distro ?? "";
      select(data, selected);
      if (!data.distributions.length) setMessage("Install a WSL2 distribution, then refresh.");
      if (save || disconnect) {
        await useAgents.getState().refreshRuntime();
        if (disconnect) setMessage("Disconnected. WSL credentials, ACPX configuration and chats are preserved.");
      }
      if (data.error) setMessage(data.error);
      else if (!disconnect && data.state === "authenticated") setMessage("Installed and configured. FreeHand reports credentials available. The first prompt verifies provider access.");
      else if (!disconnect && data.state === "configured") setMessage("Installed and configured. Check freehand status or run freehand login inside WSL.");
      else if (!disconnect && data.state === "unavailable") setMessage("Unavailable. Check executable paths and the WSL distribution.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section id="freehand-settings" aria-labelledby="freehand-heading" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3 text-xs text-zinc-500">
      <h3 id="freehand-heading" className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
        Microsoft FreeHand · WSL2
      </h3>
      <p id="freehand-risk" className="mt-1 text-amber-300">Bash commands run without ACP approval. WSL can access mounted Windows files. Only use trusted projects.</p>
      <details
        id="freehand-setup"
        className="mt-3"
        onToggle={(event) => { if (event.currentTarget.open && !busy && !setup) void refresh(false); }}
      >
        <summary id="freehand-setup-toggle" className="cursor-pointer font-medium text-zinc-300 hover:text-zinc-100">Configure WSL2</summary>
        <p id="freehand-help" className="my-2">Inside the distribution, install Linux Node.js and uv, then run</p>
        <pre id="freehand-commands" className="overflow-x-auto rounded-md bg-zinc-900 p-2 text-zinc-300">{"uv tool install freehand-ai\nfreehand login\nnpm install -g acpx\ncommand -v freehand\ncommand -v acpx"}</pre>
        <fieldset id="freehand-controls" disabled={busy} className="my-3 grid min-w-0 gap-3 text-zinc-400 sm:grid-cols-2">
          <label id="freehand-distro-label" className="flex min-w-0 flex-col gap-1 sm:col-span-2">WSL2 distribution
            <Combobox size="default" id="freehand-distro" className="w-full h-8" value={target.distro} onValueChange={picked => setup && select(setup, picked)}>
              {names.map((distro, index) => <option id={`freehand-distro-${index}`} key={distro}>{distro}</option>)}
            </Combobox>
          </label>
          {fields.map((key) => (
            <label id={`freehand-${key}-label`} key={key} className="flex min-w-0 flex-col gap-1">
              {{ freehand: "FreeHand executable", acpx: "ACPX executable", model: "Model", provider: "Provider" }[key]}
              <input id={`freehand-${key}`} className={inputClass} value={target[key]}
                placeholder={key === "model" || key === "provider" ? "Use CLI default" : "Detect Linux path"}
                onChange={(event) => { setTarget({ ...target, [key]: event.target.value }); setMessage(""); }} />
            </label>
          ))}
          <div id="freehand-actions" className="flex flex-wrap gap-2 sm:col-span-2">
            <Button id="freehand-connect" variant="primary" size="sm" disabled={!available} onClick={() => void refresh(true)}>Verify and save</Button>
            <Button id="freehand-refresh" size="sm" onClick={() => void refresh(false)}>Refresh distributions</Button>
          </div>
          {configured && (
            <label id="freehand-enabled-label" className="flex items-center gap-2 py-1 sm:col-span-2">
              <SettingsSwitch id="freehand-enabled" checked={isEnabled(agent)}
                onChange={(event) => onEnabledChange(agent, event.target.checked)} />
              Show Microsoft FreeHand ({target.distro}) in the agent selector
            </label>
          )}
          {configured && <Button id="freehand-disconnect" size="sm" variant="outline" className="h-auto py-1 text-amber-300 sm:col-span-2" onClick={() => void refresh(false, true)}>Disconnect from ce-ade and keep WSL chats</Button>}
        </fieldset>
        <p id="freehand-config">Saving immediately updates the FreeHand entry in ~/.acpx/config.json inside WSL. Defaults apply to new sessions. Keep credentials in the CLI.</p>
        <p id="freehand-status" role="status" className="mt-1 break-words text-sky-300">{busy ? "Checking WSL…" : message || (!available ? "WSL2 distribution unavailable" : configured ? "Configured. Refresh to check installation and sign-in." : "Verify and save to detect Linux executables.")}</p>
      </details>
    </section>
  );
}
