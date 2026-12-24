import { useEffect, useRef, useState } from "react";
import { ChevronRight, Copy, Server, Unplug } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Button } from "../../Button";
import { cn } from "@/lib/cn";

type Props = {
  open: boolean;
  toggle: () => void;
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

export function RelaySettings({ open, toggle, origin, setOrigin, name, setName, desktopId, paired, running, start, stop, error }: Props) {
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

  return <section id="connect-settings" className="border-t border-zinc-800">
    <button id="connect-settings-toggle" className="flex w-full items-center gap-2 rounded py-3 text-left hover:bg-zinc-800/50"
      aria-expanded={open} aria-controls="connect-relay-form" onClick={toggle}>
      <Server size={16} className="shrink-0 text-zinc-400"/>
      <span id="connect-settings-title" className="flex-1 font-medium">Relay settings</span>
      {latency !== undefined && <span id="connect-latency" className="text-zinc-400">{latency} ms</span>}
      <ChevronRight size={14} className={cn("shrink-0 text-zinc-400", open && "rotate-90")}/>
    </button>
    <form id="connect-relay-form" hidden={!open} className="grid min-w-0 gap-3 pb-3 [&[hidden]]:hidden @min-[480px]:grid-cols-2"
      onSubmit={event => { event.preventDefault(); start(); }}>
      <label id="connect-name-label" className="grid min-w-0 gap-1">Desktop name
        <input id="connect-relay-name" className={field} value={name} disabled={running} maxLength={40} onChange={e => setName(e.target.value)}/>
      </label>
      <label id="connect-server-label" className="grid min-w-0 gap-1">Relay server
        <input id="connect-relay-server" type="url" required className={field} disabled={running || paired}
          placeholder="https://companion.example.com" value={origin} onChange={e => edit(e.target.value)}/>
      </label>
      {error && <p id="connect-error" role="alert" className="col-span-full text-red-400">{error}</p>}
      {paired && <p id="connect-server-lock" className="col-span-full text-zinc-400">Devices are paired to this server. Revoke their access before changing servers.</p>}
      <div id="connect-health" className="col-span-full flex flex-wrap items-center gap-2">
        <Button id="connect-test-relay" size="sm" disabled={testing || !origin} onClick={test}>{testing ? "Testing…" : "Test relay"}</Button>
        <span id="connect-health-result" role="status" className={failure ? "text-red-400" : "text-emerald-400"}>
          {failure || (latency !== undefined && "Reachable · " + latency + " ms")}
        </span>
      </div>
      <div id="connect-register" className="col-span-full grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <p id="connect-register-info" className="col-span-full text-zinc-400">Add this public ID to COMPANION_DESKTOP_IDS on the relay once.</p>
        <code id="connect-desktop-id" className="select-text break-all font-mono">{desktopId}</code>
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
