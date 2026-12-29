import { useEffect, useRef, useState } from "react";
import { Copy, Server, Unplug } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Button } from "../../Button";
import { cn } from "@/lib/cn";

type Props = {
  open: boolean;
  origin: string;
  setOrigin: (value: string) => void;
  name: string;
  setName: (value: string) => void;
  desktopId?: string;
  paired: boolean;
  running: boolean;
  start: () => void;
  stop: () => void;
  error: string;
};

const field = "h-7 w-full min-w-0 rounded border border-zinc-700 bg-zinc-950 px-2 focus-visible:outline-sky-500 disabled:opacity-70";

export function RelaySettings({ open, origin, setOrigin, name, setName, desktopId, paired, running, start, stop, error }: Props) {
  const [testing, setTesting] = useState(false);
  const [latency, setLatency] = useState<number>();
  const [failure, setFailure] = useState("");
  const [copy, setCopy] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function edit(value: string) {
    request.current?.abort();
    setOrigin(value);
    setTesting(false);
    setFailure("");
    setLatency(undefined);
  }

  async function test() {
    const controller = new AbortController();
    request.current = controller;
    setTesting(true);
    setLatency(undefined);
    setFailure("");
    try {
      const endpoint = new URL(origin.trim());
      if (endpoint.protocol !== "https:" || endpoint.origin !== origin.trim().replace(/\/$/, "")) throw Error();
      const before = performance.now();
      const response = await fetch(endpoint.origin + "/healthz", {
        cache: "no-store", credentials: "omit", redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
      });
      if (!response.ok || await response.text() !== "ok") throw Error();
      if (!controller.signal.aborted) setLatency(Math.round(performance.now() - before));
    } catch {
      if (!controller.signal.aborted) setFailure("Check the HTTPS address and relay health endpoint, then retry.");
    } finally {
      if (!controller.signal.aborted) setTesting(false);
    }
  }

  return <section id="connect-settings" hidden={!open} aria-labelledby="connect-settings-title" className="border-t border-zinc-800">
    <h3 id="connect-settings-heading" className="flex items-center gap-2 py-3">
      <Server size={16} className="shrink-0 text-zinc-400"/>
      <span id="connect-settings-title" className="flex-1 font-medium">Relay settings</span>
      {latency !== undefined && <span id="connect-latency" className="text-zinc-400">{latency} ms</span>}
    </h3>
    <form id="connect-relay-form" className="grid min-w-0 gap-3 pb-4 @min-[520px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
      onSubmit={event => { event.preventDefault(); start(); }}>
      <label id="connect-name-label" className="grid min-w-0 gap-1 self-start">Desktop name
        <input id="connect-relay-name" className={field} value={name} disabled={running} maxLength={40} onChange={e => setName(e.target.value)}/>
      </label>
      <div id="connect-health" className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
        <label id="connect-server-label" htmlFor="connect-relay-server" className="col-span-full">Relay server</label>
        <input id="connect-relay-server" type="url" required className={field} readOnly={running || paired} title={origin}
          placeholder="https://companion.example.com" value={origin} onChange={e => edit(e.target.value)}/>
        <Button id="connect-test-relay" size="sm" className="whitespace-nowrap" disabled={testing || !origin} onClick={test}>{testing ? "Testing…" : "Test relay"}</Button>
        <span id="connect-health-result" role="status" className={cn("col-span-full empty:hidden", failure ? "text-red-400" : "text-emerald-400")}>
          {failure || (latency !== undefined && "Reachable · " + latency + " ms")}
        </span>
      </div>
      {error && <p id="connect-error" role="alert" className="col-span-full text-red-400">{error}</p>}
      {(paired || running) && <p id="connect-server-lock" className="col-span-full text-zinc-400">
        {paired ? "Revoke paired devices before changing servers." : "Stop the relay to edit these settings."}
      </p>}
      <div id="connect-register" className="col-span-full grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2">
        <details id="connect-register-details" open={!running} className="min-w-0">
          <summary id="connect-register-label" className="cursor-pointer rounded py-1.5 font-medium">Desktop ID</summary>
          <code id="connect-desktop-id" className="select-text break-all font-mono text-zinc-300">{desktopId}</code>
          <p id="connect-register-info" className="mt-1 text-zinc-400">Add this public ID to COMPANION_DESKTOP_IDS on the relay once.</p>
        </details>
        <Button id="connect-copy-id" size="sm" className="whitespace-nowrap" disabled={!desktopId} onClick={() => desktopId && void writeText(desktopId).then(
          () => setCopy("Copied"), () => setCopy("Select the ID and copy it manually."))}><Copy size={14}/> Copy ID</Button>
        <span id="connect-id-result" role="status" className="col-span-full text-zinc-400 empty:hidden">{copy}</span>
      </div>
      {running ? <Button id="connect-relay-stop" size="sm" className="col-span-full" onClick={event => {
        // React can reuse this button as the Connect submitter before click activation finishes.
        event.preventDefault();
        stop();
      }}><Unplug size={14}/> Stop relay</Button>
        : <Button id="connect-relay-start" size="sm" className="col-span-full" variant="primary" type="submit" disabled={!desktopId}>Connect</Button>}
    </form>
  </section>;
}
