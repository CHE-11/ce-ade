import { SettingsSwitch } from "./SettingsSwitch";
import { useState } from "react";
import type { FreeHandSetup, FreeHandTarget } from "../../../../types/git";
import { freeHandSetup } from "../../lib/git-client";
import { useAgents } from "../../lib/stores/agents";

const blank = { distro: "", acpx: "", freehand: "", model: "", provider: "" };
const fields = ["freehand", "acpx", "provider", "model"] as const;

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
    <details id="freehand-settings" className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 text-xs text-zinc-300"
      onToggle={(event) => { if (event.currentTarget.open && !busy && !setup) void refresh(false); }}>
      <summary id="freehand-heading" className="cursor-pointer font-medium text-zinc-100">Microsoft FreeHand · WSL2</summary>
      <p id="freehand-risk" className="mt-3 text-amber-300">Bash commands run without ACP approval. WSL can access mounted Windows files. Only use trusted projects.</p>
      <p id="freehand-help" className="my-2">Inside the distribution, install Linux Node.js and uv, then run</p>
      <pre id="freehand-commands" className="rounded bg-zinc-900 p-2">{"uv tool install freehand-ai\nfreehand login\nnpm install -g acpx\ncommand -v freehand\ncommand -v acpx"}</pre>
      <fieldset id="freehand-controls" disabled={busy} className="my-3 grid gap-2 sm:grid-cols-2">
        <label id="freehand-distro-label" className="flex flex-col gap-1 sm:col-span-2">WSL2 distribution
          <select id="freehand-distro" className="rounded bg-zinc-900 p-2" value={target.distro} onChange={(event) => setup && select(setup, event.target.value)}>
            {names.map((distro, index) => <option id={`freehand-distro-${index}`} key={distro}>{distro}</option>)}
          </select>
        </label>
        {fields.map((key) => (
          <label id={`freehand-${key}-label`} key={key} className="flex flex-col gap-1">
            {{ freehand: "FreeHand executable", acpx: "ACPX executable", model: "Model", provider: "Provider" }[key]}
            <input id={`freehand-${key}`} className="rounded bg-zinc-900 p-2" value={target[key]}
              placeholder={key === "model" || key === "provider" ? "Use CLI default" : "Detect Linux path"}
              onChange={(event) => { setTarget({ ...target, [key]: event.target.value }); setMessage(""); }} />
          </label>
        ))}
        <button id="freehand-connect" type="button" disabled={!available} className="rounded bg-sky-800 p-2 disabled:opacity-50" onClick={() => void refresh(true)}>Verify and save</button>
        <button id="freehand-refresh" type="button" className="rounded bg-zinc-800 p-2" onClick={() => void refresh(false)}>Refresh distributions</button>
        {configured && (
          <label id="freehand-enabled-label" className="flex items-center gap-2 py-1 sm:col-span-2">
            <SettingsSwitch id="freehand-enabled" checked={isEnabled(agent)}
              onChange={(event) => onEnabledChange(agent, event.target.checked)} />
            Show Microsoft FreeHand ({target.distro}) in the agent selector
          </label>
        )}
        {configured && <button id="freehand-disconnect" type="button" className="rounded border border-zinc-700 p-2 text-amber-300 sm:col-span-2" onClick={() => void refresh(false, true)}>Disconnect from ce-ade and keep WSL chats</button>}
      </fieldset>
      <p id="freehand-config">Saving immediately updates the FreeHand entry in ~/.acpx/config.json inside WSL. Defaults apply to new sessions. Keep credentials in the CLI.</p>
      <p id="freehand-status" role="status" className="mt-1 break-words text-sky-300">{busy ? "Checking WSL…" : message || (!available ? "WSL2 distribution unavailable" : configured ? "Configured. Refresh to check installation and sign-in." : "Verify and save to detect Linux executables.")}</p>
    </details>
  );
}
