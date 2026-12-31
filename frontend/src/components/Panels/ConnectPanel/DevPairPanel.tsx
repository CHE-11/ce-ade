import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { DevPair } from "@/lib/dev-pair";
import { useEditor } from "@/lib/stores/editor";
import { toolIsShowing, useLayout } from "@/lib/stores/layout";
import { Button } from "../../Button";

const names = { controller: "Controller", agent: "Agent" };
const settings = [
  ["latency", "Latency", [0, 50, 100, 250, 500, 1000], " ms"],
  ["loss", "Packet loss", [0, 1, 5, 10, 25, 100], "%"],
  ["bandwidth", "Bandwidth", [0, 64, 256, 1024, 4096], " KiB/s"],
] as const;

export function DevPairPanel({ pair }: { pair: DevPair }) {
  const { state, network, log, error, phase } = useSyncExternalStore(pair.subscribe, pair.snapshot);
  const [notice, setNotice] = useState("");
  const project = useEditor(s => s.project);
  const opened = useRef(false);
  useEffect(() => {
    // CLI folders are applied after the first render. Earlier tabs get replaced
    // when the workbench restores the fixture's editor state.
    if (opened.current || project !== pair.project) return;
    opened.current = true;
    // Connect shares one portal. Leave the editor as its only visible host on launch.
    const layout = useLayout.getState();
    if (!layout.zen && (toolIsShowing(layout.left, "connect") || toolIsShowing(layout.right, "connect") ||
        (layout.bottomOpen && !layout.bottomCollapsed && layout.bottomTab === "connect"))) {
      layout.toggleTool("connect");
    }
    const editor = useEditor.getState();
    const tab = Object.entries(editor.tabs).find(([, tab]) => tab.kind === "view" && tab.tool === "connect");
    if (tab) editor.activate(tab[0]);
    else editor.openView("connect");
  }, [pair, project]);
  const connected = state.agent === "Connected" && state.controller === "Connected";
  return <section id="dev-pair" aria-label="Connection testing" className="my-2 border-y border-zinc-800 py-2">
    <details open>
      <summary id="dev-pair-title" className="cursor-pointer font-medium text-zinc-100">
        Connection testing <span className="ml-1 font-normal text-zinc-400">{pair.local ? "Local relay" : "Hosted relay"}</span>
      </summary>
      {(["controller", "agent"] as const).map(role => <div key={role} className="mt-2 flex flex-wrap items-center gap-1">
        <div id={"dev-pair-" + role} className="mr-auto min-w-28">
          <span className="font-medium">{names[role]}</span>
          <span className={state[role] === "Connected" ? "ml-2 text-emerald-400" : "ml-2 text-zinc-400"}>{state[role]}</span>
        </div>
        <Button id={"dev-pair-toggle-" + role} size="xs" disabled={!!error || state[role] === "Offline"}
          aria-label={(network[role] ? "Reconnect " : "Disconnect ") + names[role]}
          onClick={() => pair.send({ type: "offline", role, value: !network[role] })}>
          {network[role] ? "Reconnect" : "Disconnect"}
        </Button>
        <Button id={"dev-pair-restart-" + role} size="xs" disabled={!!error}
          title={"Restart " + names[role] + " without saving unsaved edits"} aria-label={"Restart " + names[role]}
          onClick={() => { if (window.confirm("Restart " + names[role] + "? Unsaved edits may be lost.")) pair.send({ type: "restart", role }); }}>
          Restart
        </Button>
      </div>)}
      <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(92px,1fr))] gap-2">
        {settings.map(([field, caption, choices, unit]) => <label key={field} className="grid gap-1 text-zinc-400">
          {caption}
          <select id={"dev-pair-" + field} value={network[field]} disabled={!!error}
            className="min-w-0 rounded border border-zinc-700 bg-zinc-900 px-1 py-1 text-zinc-100 focus-visible:outline-sky-500"
            onChange={event => pair.send({ type: "network", [field]: Number(event.target.value) })}>
            {choices.map(value => <option key={value} value={value}>{field === "bandwidth" && !value ? "Unlimited" : value + unit}</option>)}
          </select>
        </label>)}
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        <Button id="dev-pair-interrupt" size="xs" disabled={!!error} aria-pressed={network.interrupt}
          title="Drop the connection on the next file or workspace block"
          onClick={() => pair.send({ type: "interrupt", value: !network.interrupt })}>
          {network.interrupt ? "Disarm interruption" : "Interrupt transfer"}
        </Button>
        {pair.local && !connected && <Button id="dev-pair-auto" size="xs" disabled={!!error || state.agent !== "On relay" || state.controller !== "On relay"}
          onClick={() => pair.send({ type: "pair" })}>Pair automatically</Button>}
        {pair.local && connected && <Button id="dev-pair-folders" size="xs" disabled={!!error}
          title={"Allow sending and receiving files and Git handoffs for " + pair.project}
          onClick={() => {
            try { pair.enableWorkspace(); setNotice("File transfers and Git handoffs enabled here. Enable them on the other desktop too."); }
            catch (e) { setNotice(String(e)); }
          }}>Enable test folders</Button>}
      </div>
      <p id="dev-pair-notice" role="status" className="mt-1 text-zinc-400">
        {error || (phase === "mismatch" ? "Codes differ. Pair manually." : notice ||
          (connected ? "Chat and provider access are managed under Computers." :
          pair.local ? "Use Computers below for manual pairing. Revoke saved devices on both sides before pairing again." :
          "Use the same HTTPS relay on both desktops and register the Agent ID."))}
      </p>
      <details className="mt-2" onKeyDown={event => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}>
        <summary id="dev-pair-log" className="cursor-pointer text-zinc-300">Communication log · {log.length}</summary>
        <ol className="mt-1 max-h-36 overflow-auto" tabIndex={0} aria-label="Recent computer messages">
          {log.map((entry, i) => <li key={i} className="flex gap-2">
            <span className="min-w-24 text-zinc-400">{entry.role === pair.role ? "→" : "←"} {names[entry.role]}</span>
            {entry.label}{entry.dropped && <span className="text-amber-400">Dropped</span>}
          </li>)}
        </ol>
      </details>
    </details>
  </section>;
}
