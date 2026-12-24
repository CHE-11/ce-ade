import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { QrCode } from "lucide-react";
import { cn } from "@/lib/cn";
import { directConnect, directInterfaces, revealInExplorer } from "@/lib/git-client";
import { desktopDirect } from "@/lib/companion/direct";
import type { DirectState, DirectAction } from "../../../../../types/git";
import { Hosted, type Grant } from "../../../../../companion/src/components/Hosted";
import { bridge, companionSources, observe, SharingControls } from "../CompanionPanel/CompanionPanel";
import { missingLinks, routes } from "@/lib/companion/routes";
import { identity, relayClient, type Identity, type Phone } from "../../../../../companion/src/lib/relay";
import { qrPath, qrSize } from "./qr";

const button = "rounded border border-zinc-700 px-2 py-1.5 font-medium hover:bg-zinc-700/30 focus-visible:outline-2 disabled:opacity-50";
const field = "w-full min-w-0 rounded border border-zinc-700 bg-transparent px-2 py-1.5";
const primary = cn(button, "bg-zinc-100 text-zinc-900 hover:bg-zinc-200");

export function ConnectPanel() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const notify = () => window.dispatchEvent(new Event("connect-panel"));
    const observer = new ResizeObserver(notify);
    if (ref.current) observer.observe(ref.current);
    notify();
    return () => { observer.disconnect(); queueMicrotask(notify); };
  }, []);
  return <div id="connect-panel" data-connect-panel ref={ref} className="min-h-0 flex-1 overflow-auto">
    {getCurrentWindow().label !== "main" && "Use Connect in the main window."}
  </div>;
}

export function ConnectRuntime() {
  const [target, locate] = useState<HTMLElement | null>(null);
  const [state, set] = useState<DirectState>();
  const [busy, wait] = useState<DirectAction>();
  const [error, fail] = useState("");
  const [notice, report] = useState("");
  const [revoking, confirmAll] = useState(false);
  const [address, edit] = useState("");
  const [managed, issue] = useState(false);
  const [network, selectNetwork] = useState("");
  const [interfaces, found] = useState<Awaited<ReturnType<typeof directInterfaces>>>();
  const [port, configure] = useState("7451");
  const generation = useRef(0);
  const main = getCurrentWindow().label === "main";
  useLayoutEffect(() => {
    if (!main) return;
    const find = () => locate(Array.from(document.querySelectorAll<HTMLElement>("[data-connect-panel]"))
      .find(panel => panel.getClientRects().length) ?? null);
    find();
    window.addEventListener("connect-panel", find);
    return () => window.removeEventListener("connect-panel", find);
  }, [main]);
  const run = state?.run;
  const [mode, choose] = useState<"Direct Wi-Fi"|"Relay">("Direct Wi-Fi");
  const [self, identify] = useState<Identity>();
  const [relay, connect] = useState<ReturnType<typeof relayClient>>();
  const [relayUrl, url] = useState("");
  const [label, rename] = useState("My desktop");
  const [phones, list] = useState<Phone[]>([]);
  const [link, associate] = useState("");
  useEffect(()=>associate(""),[relay?.state.match]);
  const [, redraw] = useState(0);
  const bus = useMemo(() => routes(), []);
  const local = useMemo(() => run ? desktopDirect(run) : undefined, [run]);
  useEffect(() => local && bus.attach("local", local), [bus, local]);
  useEffect(() => relay && bus.attach("relay", relay.client), [bus, relay]);
  useEffect(() => {
    if (!main) return;
    url(localStorage.getItem("relay.origin") ?? "");
    rename(localStorage.getItem("relay.name") ?? "My desktop");
    try { list(JSON.parse(localStorage.getItem("relay.devices") ?? "[]")); } catch { fail("Could not read relay devices."); }
    void identity("desktop").then(identify, () => fail("Relay identity storage unavailable."));
  }, [main]);
  function savePhones(next: Phone[]) {
    localStorage.setItem("relay.devices", JSON.stringify(next));
    list([...next]);
  }
  function startRelay() {
    if (!self) return;
    if (phones.some(p => p.link) && !state) {
      fail("Wait for the desktop device list before starting linked devices.");
      return;
    }
    try {
      const origin = relayUrl.trim().replace(/\/$/, "");
      if (phones.length && origin !== localStorage.getItem("relay.origin"))
        throw Error("Revoke relay devices before changing relay server.");
      const removed = missingLinks(phones, state?.devices ?? []);
      const approved = phones.filter(p => !removed.includes(p.key));
      if (removed.length) savePhones(approved);
      const transport = relayClient({ origin, self, phones: approved, name: label.trim() || "My desktop",
        update: () => redraw(n => n + 1), save: savePhones });
      localStorage.setItem("relay.origin", origin);
      localStorage.setItem("relay.name", label);
      url(origin); fail(""); connect(transport);
    } catch (e) { fail(String(e)); }
  }
  function revokeRelay(key?: string) {
    if (relay) relay.revoke(key);
    else savePhones(phones.filter(p => key && p.key !== key));
  }
  useEffect(() => {
    if (!main || !state) return;
    const removed = missingLinks(phones, state.devices);
    if (!removed.length) return;
    try {
      if (relay) for (const key of removed) relay.revoke(key);
      else savePhones(phones.filter(p => !removed.includes(p.key)));
    } catch {
      connect(undefined);
      fail("Relay stopped. Could not save device revocation. Check local storage.");
    }
  }, [main, state, phones, relay]);
  const remote = mode === "Relay";
  const rs = relay?.state;
  useEffect(() => {
    // A workbench reload can leave the native server running with the panel closed.
    // Discover it once on mount, then only poll while it is serving.
    if (!main || (state && !run)) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const ticket = generation.current;
      try {
        const next = await directConnect("status");
        if (closed || ticket !== generation.current) return;
        if (!state) { edit(next.origin); configure(String(next.port)); }
        set(next);
      } catch (e) {
        if (!closed && ticket === generation.current) fail(String(e));
      } finally {
        if (!closed && (run || target)) timer = setTimeout(refresh, target ? 1000 : 5000);
      }
    };
    void refresh();
    return () => { closed = true; clearTimeout(timer); };
  }, [main, target, run, !!state]);
  const direct = useMemo(() => {
    if (!run && !relay) return;
    const key = "connect.sharing.v2";
    let grant: Grant | undefined;
    try { grant = JSON.parse(localStorage.getItem(key) ?? (run ? localStorage.getItem("connect.sharing.v1." + state?.origin) : null) ?? "null") ?? undefined; } catch { /* Start with sharing off. */ }
    return { client: bus.client, grant, async save(next?: Grant) {
      if (run) await directConnect("resetPeers", { run });
      if (next) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.setItem(key, "null");
    }};
  }, [run, state?.origin, relay, bus]);
  async function act(action: DirectAction, id = "", name = "") {
    if (busy) return;
    wait(action); fail(""); report("");
    generation.current++;
    try {
      const origin = network ? "https://" + network + ":" + port : address.trim().replace(/\/$/, "");
      const next = await directConnect(action, { run, id, name, port: Number(port), origin, lan: network || undefined, managed: !!network && managed });
      set(next);
      if (action === "revokeAll") revokeRelay();
      if (action === "revoke") {
        const linked = phones.filter(p => p.link === id);
        if (relay) for (const p of linked) relay.revoke(p.key);
        else savePhones(phones.filter(p => p.link !== id));
      }
      if (action === "start") edit(next.origin);
      if (action === "rename") report("Device renamed.");
      if (action === "check") report(next.trust ? "This desktop verified its own certificate. Open the address on your phone to confirm trust." : "HTTPS reaches this desktop. Open the address on your phone to check its network.");
    } catch (e) { fail(String(e)); }
    finally { generation.current++; wait(undefined); }
  }
  const offer = remote ? rs?.offer : state?.offer;
  const path = useMemo(() => offer && qrPath(offer.link), [offer?.link]);
  const pending = remote ? rs?.match ? { name: rs.name, id: rs.match } : null : state?.pending;
  const count = state?.devices.filter(device => device.connected).length ?? 0;
  const status = remote ? rs?.status ?? "Relay stopped" : busy === "start" ? "Starting…" : pending ? "Awaiting approval" :
    count ? count + " connected" : run ? "Server running" : state ? "Server stopped" : "Checking server…";
  const seconds = offer ? Math.max(0, Math.ceil((offer.expires - Date.now()) / 1000)) : 0;
  const [sharing, host] = useState<HTMLDivElement | null>(null);
  if (!main) return null;
  return <>
    {direct && <Hosted direct={direct} observe={observe} bridge={bridge} sources={companionSources()}
      sharing={SharingControls} render={view => sharing ? createPortal(view, sharing) : null} />}
    {target && createPortal(<section id="connect-controls" className="grid min-w-0 gap-3 p-3 text-xs [overflow-wrap:anywhere]">
      <header id="connect-header" className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="connect-title" className="text-sm font-medium">Connect</h2>
        <span id="connect-state" role="status" className="flex items-center gap-1.5">
          <span id="connect-indicator" className={cn("size-2 rounded-full",(remote ? rs?.ready : run) ? "bg-emerald-500" : "bg-zinc-500")} />{status}
        </span>
      </header>
      <div role="group" aria-label="Connection method" className="flex gap-1">
        {(["Direct Wi-Fi","Relay"] as const).map(method => <button key={method} id={method==="Relay"?"connect-mode-relay":"connect-mode-direct"} aria-pressed={mode===method}
          className={cn(button,"flex-1",mode===method && "bg-zinc-500/20")} onClick={()=>{choose(method);fail("");report("");}}>{method}</button>)}
      </div>
      {remote && <form className="grid gap-2" onSubmit={e=>{e.preventDefault();startRelay();}}>
        <label>Relay server<input id="connect-relay-server" type="url" required className={field} disabled={!!relay} placeholder="https://companion.example.com" value={relayUrl} onChange={e=>url(e.target.value)}/></label>
        <label>Desktop name<input id="connect-relay-name" maxLength={40} className={field} disabled={!!relay} value={label} onChange={e=>rename(e.target.value)}/></label>
        <details><summary>Register this desktop</summary>
          Add this public ID to COMPANION_DESKTOP_IDS on the relay once.
          <p className="select-text font-mono">{self?.id}</p>
          <button type="button" className={button} onClick={()=>self && void writeText(self.id)}>Copy desktop ID</button>
        </details>
        <button type="button" className={button} onClick={async()=>{
          try {
            const endpoint=new URL(relayUrl);
            if(endpoint.protocol!=="https:"||endpoint.origin!==relayUrl.replace(/\/$/,""))throw Error();
            const before=performance.now();
            const response=await fetch(endpoint.origin+"/healthz",{cache:"no-store",credentials:"omit",redirect:"error",signal:AbortSignal.timeout(6000)});
            if(!response.ok || (await response.text())!=="ok")throw Error();
            fail("");report("Relay reachable · "+Math.round(performance.now()-before)+" ms");
          }catch{report("");fail("Relay unavailable. Check HTTPS and /healthz.");}
        }}>Test relay</button>
        {!relay && <button id="connect-relay-start" className={primary} disabled={!self}>Connect to relay</button>}
        {relay && <button id="connect-relay-stop" type="button" className={button} onClick={()=>connect(undefined)}>Stop relay connection</button>}
      </form>}
      {error && <p id="connect-error" role="alert" className="text-red-400">{error}</p>}
      {notice && <p id="connect-notice" role="status">{notice}</p>}
      {pending && <section id="connect-approval" className="grid gap-2 border-y border-zinc-700 py-3">
        <strong id="connect-request">Allow {pending.name}?</strong>
        <p id="connect-match">Match {remote ? pending.id : pending.id.slice(0,6)} on the phone. Approved devices get your current sharing permissions.</p>
        {remote && <select className={field} aria-label="Link existing phone" value={link} onChange={e=>associate(e.target.value)}>
          <option value="">New device</option>
          {state?.devices.map(d=><option key={d.id} value={d.id}>Link to {d.name}</option>)}
        </select>}
        <div id="connect-choices" className="flex gap-2">
          <button id="connect-reject" className={button} disabled={!!busy} onClick={()=>remote ? relay?.reject() : void act("reject",pending.id)}>Reject</button>
          <button id="connect-approve" className={primary} disabled={!!busy} onClick={()=>{if(remote){
            try { relay?.approve(link || undefined, pending.id); associate(""); }
            catch { fail("Could not save this phone. Check local storage and pair again."); }
          }else void act("approve",pending.id); }}>Allow</button>
        </div>
      </section>}
      {!remote && !run && <form id="connect-setup" className="grid gap-3" onSubmit={e=>{e.preventDefault();void act("start");}}>
        <p id="connect-intro">Use the same private network. Keep ce-ade running.</p>
        <button type="button" className={button} onClick={()=>void directInterfaces().then(result=>{
          found(result);selectNetwork(result.addresses[0]??"");
          if(!result.addresses.length)fail("No private IPv4 adapter found. Check Wi-Fi or use a proxy.");
          else fail("");
        },e=>fail(String(e)))}>Find Wi-Fi and Ethernet addresses</button>
        {interfaces && <label>Network interface<select className={field} value={network} onChange={e=>selectNetwork(e.target.value)}>
          {interfaces.addresses.map(ip=><option key={ip}>{ip}</option>)}
          <option value="">Advanced · Loopback HTTPS proxy</option>
        </select></label>}
        {network ? <>
          <p className="select-text">https://{network}:{port}</p>
          {interfaces?.canIssue && <label className="flex items-start gap-2">
            <input id="connect-managed-tls" type="checkbox" checked={managed} onChange={e=>issue(e.target.checked)} className="mt-0.5"/>
            Generate and renew the Wi-Fi certificate
          </label>}
          {managed && interfaces?.canIssue ? <p id="connect-managed-help">
            Starting creates a local issuing authority for this address in Windows Credential Manager. You’ll need to trust its public certificate on your phone.
          </p> : <details open><summary>Certificate setup</summary>
            <p>Use a trusted server certificate with IP SAN {network}. Save its PEM chain as connect.crt and its matching private key as connect.key in this desktop-only folder.</p>
            <code className="select-text">{interfaces?.folder}</code>
            <p>Trust the issuing authority on the phone. Keep the key private. Restart after renewal. Allow the selected port on private networks and avoid guest Wi-Fi isolation.</p>
          </details>}
        </> : <>
        <label id="connect-address-label" className="grid gap-1">HTTPS address
          <input id="connect-address" required type="url" className={field} placeholder="https://desktop.example.ts.net" value={address} onChange={e=>edit(e.target.value)}/>
        </label>
        </>}
        <label id="connect-port-label" className="grid gap-1">Local port
          <input id="connect-port" required type="number" min={1024} max={65535} className={field} value={port} onChange={e=>configure(e.target.value)}/>
        </label>
        <button id="connect-start" className={primary} disabled={!state || !!busy}>Start server</button>
      </form>}
      {(remote ? rs?.ready : run) && <>
        {!remote && state && <><p id="connect-origin">{state.origin} · Local port {state.port}</p>
        {state.trust && <details id="connect-trust" open={!state.devices.length}>
          <summary className="cursor-pointer font-medium">Trust this desktop on your phone</summary>
          <div className="mt-2 grid gap-2">
            <p>Transfer only the public .cer file using a trusted channel. Compare its SHA-256 fingerprint before trusting it. A trusted root can authorize websites on your device.</p>
            <code className="select-text break-all">{state.trust.fingerprint}</code>
            <button type="button" id="connect-show-root" className={button} onClick={()=>void revealInExplorer(state.trust!.path).catch(e=>fail(String(e)))}>Show public certificate</button>
            <p>On iPhone, install the profile and enable trust in Settings → General → About → Certificate Trust Settings. On Android, use Install a CA certificate in security settings.</p>
            <p>Server certificate valid until {new Date(state.trust.expires).toLocaleDateString()}. Renews automatically. Remove old roots when you retire an address.</p>
          </div>
        </details>}
        <button id="connect-check-route" className={button} disabled={!!busy} onClick={()=>void act("check")}>{busy==="check"?"Checking HTTPS…":"Check connection"}</button></>}
        {offer && <section id="connect-offer" className="grid justify-items-center gap-2">
          {path ? <svg id="connect-qr" role="img" aria-label="Pairing QR code" viewBox={`0 0 ${qrSize(offer.link)} ${qrSize(offer.link)}`} shapeRendering="crispEdges" className="w-full max-w-[245px] bg-white">
            <path id="connect-qr-modules" d={path} fill="black"/>
          </svg> : <p id="connect-long">Address too long for QR. Use the manual code.</p>}
          <p id="connect-scan">Scan with your phone camera or enter this code at the address above.</p>
          <strong id="connect-code" className="font-mono text-lg tracking-widest">{offer.code}</strong>
          <span id="connect-expiry">Expires in {Math.floor(seconds/60)}:{String(seconds%60).padStart(2,"0")}</span>
        </section>}
        {!pending && <div id="connect-invite-actions" className="flex flex-wrap gap-2">
          <button id="connect-invite" disabled={!!busy} className={cn(primary,"flex items-center gap-2")} onClick={()=>remote ? relay?.invite() : void act("invite")}><QrCode size={14}/>{offer?"Refresh QR":"Pair a phone"}</button>
          {offer && <button id="connect-copy" className={button} onClick={()=>void writeText(offer.link).then(()=>report("Pairing link copied."),()=>fail("Could not copy. Use the manual code."))}>Copy link</button>}
        </div>}
      </>}
      {direct && <details id="connect-sharing" open><summary id="connect-sharing-label" className="mb-2 cursor-pointer font-medium">Sharing permissions</summary>
          <div id="connect-grants" ref={host}/>
        </details>}
      {!remote && <details id="connect-guide" className="border-t border-zinc-700/60 pt-3">
        <summary id="connect-guide-title" className="cursor-pointer font-medium">Remote access setup</summary>
        <ol id="connect-steps" className="mt-2 grid list-decimal gap-2 pl-4">
          <li id="connect-vpn">For cellular access, connect both devices to your private network. With Tailscale Serve, forward the HTTPS site to <code id="connect-loopback">http://127.0.0.1:{port}</code>.</li>
          <li id="connect-proxy">For local Wi-Fi or a custom proxy, use a dedicated trusted HTTPS hostname. Preserve Host and Origin and forward WebSocket upgrades.</li>
          <li id="connect-check">Open the address on your phone before pairing. If it fails, check the certificate, VPN and port. Server status only checks this desktop.</li>
        </ol>
      </details>}
      <h3 id="connect-devices" className="border-t border-zinc-700/60 pt-3 font-medium">Paired devices</h3>
      {phones.map(p=><div key={p.key} className="grid gap-1">
        <span>{p.name} · Relay · {rs?.connected.includes(p.key)?"Connected":"Last seen "+new Date(p.lastSeen).toLocaleString()}</span>
        <form className="flex gap-2" onSubmit={e=>{
          e.preventDefault();
          const name=String(new FormData(e.currentTarget).get("name")??"").trim();
          if(!name)return;
          if(relay)relay.rename(p.key,name);
          else savePhones(phones.map(x=>x.key===p.key?{...x,name}:x));
        }}>
          <input className={field} aria-label="Relay device name" maxLength={40} name="name" defaultValue={p.name} required/>
          <button className={button}>Rename</button>
        </form>
        {rs?.connected.includes(p.key) && <button className={button} onClick={()=>relay?.disconnect(p.key)}>Disconnect</button>}
        <button className={button} onClick={()=>p.link && state?.devices.some(d=>d.id===p.link) ? void act("revoke",p.link) : revokeRelay(p.key)}>{p.link?"Revoke both routes":"Revoke"}</button>
      </div>)}
      {!phones.length && !state?.devices.length && <p id="connect-empty">No phones paired yet.</p>}
      {state?.devices.map(device=><details id={"connect-device-"+device.id} key={device.id}>
        <summary id={"connect-label-"+device.id} className="cursor-pointer">{device.name} · Direct · {device.connected?"Connected":"Last seen "+new Date(device.lastSeen).toLocaleString()}</summary>
        <div id={"connect-actions-"+device.id} className="mt-2 flex flex-wrap gap-2">
          <form id={"connect-rename-form-"+device.id} className="flex w-full gap-2" onSubmit={e=>{
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
            if(name) void act("rename",device.id,name);
          }}>
            <input id={"connect-name-"+device.id} className={field} name="name" aria-label="Device name" defaultValue={device.name} maxLength={40} required/>
            <button id={"connect-rename-"+device.id} className={button} disabled={!!busy}>Rename</button>
          </form>
          {device.connected && <button id={"connect-close-"+device.id} className={button} onClick={()=>void act("disconnect",device.id)}>Disconnect</button>}
          <button id={"connect-revoke-"+device.id} className={button} onClick={()=>void act("revoke",device.id)}>Revoke</button>
        </div>
      </details>)}
      {(!!phones.length || !!state?.devices.length) && (revoking ? <div id="connect-confirm" className="grid gap-2">
        <p id="connect-confirm-text">Each device will need to pair again.</p>
        <button id="connect-confirm-all" className={button} disabled={!!busy} onClick={()=>{confirmAll(false);void act("revokeAll");}}>Confirm revocation</button>
        <button id="connect-cancel-all" className={button} onClick={()=>confirmAll(false)}>Cancel</button>
      </div> : <button id="connect-revoke-all" className={button} onClick={()=>confirmAll(true)}>Revoke all devices</button>)}
      {!remote && run && <button id="connect-stop" className={button} disabled={!!busy} onClick={()=>void act("stop")}>Stop server</button>}
    </section>,target)}
  </>;
}
