import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Bell, ChevronRight, LoaderCircle, Monitor, QrCode, Smartphone, Unplug } from "lucide-react";
import { alertDetails, sharesAlert, type CompanionAlert } from "@/lib/companion/desktop";
import { cn } from "@/lib/cn";
import { ComputersView } from "./ComputersView";
import { connectComputers, exchange } from "@/lib/stores/remote-computers";
import { useRelayStatus } from "@/lib/stores/relay-status";
import { dismissToast, showToast } from "@/lib/stores/toasts";
import { Hosted, type Grant } from "../../../../../companion/src/components/Hosted";
import { identity, relayClient, type Identity, type Phone } from "../../../../../companion/src/lib/relay";
import { bridge, connectSources, observe, SharingControls, sharingSummary } from "./SharingControls";
import { Button } from "../../Button";
import { DeviceList } from "./DeviceList";
import { useNotificationTest } from "./NotificationTest";
import { PairDevice } from "./PairDevice";
import { RelaySettings } from "./RelaySettings";

export function ConnectPanel({editor = false}: {editor?: boolean}) {
  const id = "connect-host-" + useId();
  const ref = useRef<HTMLDivElement>(null);
  function showHere() {
    window.dispatchEvent(new CustomEvent("connect-panel", { detail: ref.current }));
  }
  useLayoutEffect(() => {
    const notify = () => { window.dispatchEvent(new Event("connect-panel")); };
    let visible = false;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width > 0 && entry.contentRect.height > 0;
      if (next && !visible) showHere();
      else notify();
      visible = next;
    });
    if (ref.current) observer.observe(ref.current);
    notify();
    return () => { observer.disconnect(); queueMicrotask(notify); };
  }, []);
  return <div id={id} data-connect-panel={editor ? "editor" : "sidebar"} ref={ref} className="flex min-h-0 flex-1 flex-col @container">
    {getCurrentWindow().label !== "main" ? "Use Connect in the main window." :
      <div id={id+"-placeholder"} className="hidden gap-2 p-3 text-xs text-zinc-400 only:grid">
        Connect is open in another pane.
        <Button id={id+"-show"} size="sm" onClick={() => {
          showHere();
          requestAnimationFrame(() => document.getElementById("connect-panel")?.focus());
        }}>Show here</Button>
      </div>}
  </div>;
}

const alertOptions = [
  ["done", "Chat finished"], ["cancelled", "Chat stopped"],
  ["approval", "Approval needed"], ["question", "Question asked"],
  ["error", "Chat error"], ["permissionDenied", "Permission denied"],
  ["timeout", "Chat timed out"], ["usage", "Usage limit reached"],
] as const;

export function ConnectRuntime() {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [session, setSession] = useState(0);
  const [settings, setSettings] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState("");
  const [sharing, setSharing] = useState<HTMLDivElement | null>(null);
  // Move one portal between panel hosts so drafts survive tab and sidebar changes.
  const root = useMemo(() => {
    const element = document.createElement("div");
    element.id = "connect-panel";
    element.tabIndex = -1;
    element.className = "min-h-0 flex-1 overflow-auto";
    return element;
  }, []);
  const scroll = useRef(0);
  useLayoutEffect(() => {
    if (!target) return;
    target.appendChild(root);
    root.scrollTop = scroll.current;
    const remember = () => { scroll.current = root.scrollTop; };
    root.addEventListener("scroll", remember);
    return () => { root.removeEventListener("scroll", remember); root.remove(); };
  }, [target, root]);
  const main = getCurrentWindow().label === "main";
  useLayoutEffect(() => {
    if (!main) return;
    const find = (event?: Event) => {
      const panels = Array.from(document.querySelectorAll<HTMLElement>("[data-connect-panel]"))
        .filter(panel => panel.getClientRects().length);
      const requested = event instanceof CustomEvent ? event.detail : null;
      setTarget(panels.find(panel => panel === requested)
        ?? panels.find(panel => panel === root.parentElement)
        ?? panels.find(panel => panel.dataset.connectPanel === "editor")
        ?? panels[0] ?? null);
    };
    find();
    window.addEventListener("connect-panel", find);
    return () => window.removeEventListener("connect-panel", find);
  }, [main, root]);
  const [self, setIdentity] = useState<Identity>();
  const [relay, setRelay] = useState<ReturnType<typeof relayClient>>();
  const [relayUrl, setRelayUrl] = useState("");
  const [startupOrigin, setStartupOrigin] = useState("");
  const [label, setLabel] = useState("My desktop");
  const [phones, setPhones] = useState<Phone[]>([]);
  const [alerts, setAlerts] = useState(true);
  const [muted, setMuted] = useState<string[]>([]);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!main) return;
    const savedOrigin = localStorage.getItem("relay.origin") ?? "";
    setAlerts(localStorage.getItem("relay.alerts") !== "off");
    setMuted(alertOptions.map(([event]) => event).filter(event =>
      localStorage.getItem("relay.alerts." + event) === "off"));
    setRelayUrl(savedOrigin);
    setSettings(!savedOrigin);
    setLabel(localStorage.getItem("relay.name") ?? "My desktop");
    try {
      // A linked grant depended on a separate device record. Require fresh approval.
      const saved: (Phone & { link?: string })[] = JSON.parse(localStorage.getItem("relay.devices") ?? "[]");
      const approved = saved.filter(phone => !phone.link);
      setPhones(approved);
      setStartupOrigin(savedOrigin);
      if (approved.length !== saved.length) setNotice("Pair previously linked phones again to use the relay.");
    } catch { setError("Could not read relay devices."); }
    let active = true;
    void identity("desktop").then(
      keys => { if (active) setIdentity(keys); },
      () => { if (active) setError("Relay identity storage unavailable."); },
    );
    return () => { active = false; };
  }, [main]);
  // Consume the saved address once so Stop and edits never trigger another automatic start.
  useEffect(() => {
    if (!self || !startupOrigin) return;
    setStartupOrigin("");
    if (relayUrl === startupOrigin) startRelay();
  }, [self, startupOrigin, relayUrl]);
  function savePhones(next: Phone[]) {
    localStorage.setItem("relay.devices", JSON.stringify(next));
    setPhones([...next]);
  }
  function startRelay(retry = false) {
    if (!self || (relay && !retry)) return;
    try {
      const origin = relayUrl.trim().replace(/\/$/, "");
      if ((phones.length || exchange.devices.length) && origin !== localStorage.getItem("relay.origin"))
        throw Error("Revoke relay devices before changing relay server.");
      const name = label.trim() || "My desktop";
      const pushError = () => setNotice("Could not deliver an alert. Check notification settings on the paired device.");
      const sender = identity("web-push").then(keys => ({ sign: keys.sign, publicKey: keys.pushKey }));
      void sender.catch(pushError);
      const transport = relayClient({ origin, self, phones: [...phones], name, sender, pushError, computers: exchange,
        update: () => redraw(n => n + 1), save: savePhones });
      localStorage.setItem("relay.origin", origin);
      localStorage.setItem("relay.name", name);
      setLabel(name);
      setRelayUrl(origin);
      setError("");
      setSession(n => n + 1);
      setRelay(transport);
      setSettings(false);
      setPairing(false);
      setPairError("");
    } catch (e) { setError(String(e)); setSettings(true); }
  }
  function revokeRelay(key?: string) {
    if (relay) relay.revoke(key);
    else savePhones(phones.filter(p => key && p.key !== key));
  }
  const connection = useMemo(() => {
    if (!relay) return;
    const key = "connect.sharing.v2";
    let grant: Grant | undefined;
    try { grant = JSON.parse(localStorage.getItem(key) ?? "null") ?? undefined; } catch { /* Start with sharing off. */ }
    return { client: relay.client, get grant() { return grant; }, async save(next?: Grant) {
      localStorage.setItem(key, JSON.stringify(next ?? null));
      grant = next;
      redraw(n => n + 1);
    }};
  }, [relay]);
  useEffect(() => {
    if (!relay || !alerts || !connection) return;
    let active = true;
    function notify(e: Event) {
      if (!relay?.phones?.some(phone => phone.subscription)) return;
      const detail = (e as CustomEvent<CompanionAlert>).detail;
      if (muted.includes(detail.event === "noSession" ? "error" : detail.event)) return;
      const grant = connection?.grant;
      const allowed = () => active && grant === connection?.grant && sharesAlert(grant, detail);
      if (grant && allowed()) void alertDetails(detail, grant, allowed).then(({ chat, badge }) => {
        if (allowed()) return relay?.push(detail.event, allowed, chat, badge);
      }).catch(() => setNotice("Could not send a chat notification."));
    }
    window.addEventListener("companion-alert", notify);
    return () => { active = false; window.removeEventListener("companion-alert", notify); };
  }, [relay, connection, alerts, muted]);
  const state = relay?.state;
  const ready = state?.ready;
  const notification = useNotificationTest(ready && phones.length ? relay : undefined, phones);
  const connecting = state?.status === "Connecting…" || (!!startupOrigin && !error);
  const reconnecting = state?.status.includes("Reconnecting") || state?.status.startsWith("Waiting");
  const failed = relay && !ready && !connecting && !reconnecting;
  const status = ready ? "Connected" : connecting ? "Connecting…" : state?.status || (relayUrl ? "Relay stopped" : "Set up connection");
  const phase = ready ? "connected" : reconnecting ? "reconnecting" : connecting ? "connecting"
    : failed || error ? "failed" : relayUrl ? "stopped" : "setup";
  const detail = error || state?.status || "";
  useEffect(() => {
    if (main) useRelayStatus.setState({ phase, detail });
  }, [main, phase, detail]);
  useEffect(() => {
    if (!ready) return;
    const id = showToast({ id: "relay-connected", tone: "success", message: "Connected to Relay!" });
    return () => dismissToast(id);
  }, [ready]);
  useEffect(() => {
    if (!main || !self || !relay) return;
    try { return connectComputers(relayUrl, self, label); }
    catch { setError("Computer pairings could not be loaded. Check desktop storage."); }
  }, [main, self, relay]);
  const pending = state?.computerInvite ? undefined : state?.match;
  const offer = state?.computerInvite ? undefined : state?.offer;
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (offer || pending || !ready) setWaiting(false);
    if (!ready) setPairing(false);
    if (!waiting) return;
    const timer = setTimeout(() => setWaiting(false), 6000);
    return () => clearTimeout(timer);
  }, [waiting, offer, pending, ready]);
  function invite() {
    try {
      setPairError("");
      relay?.invite();
      setPairing(true);
      setWaiting(true);
    } catch { setPairError("Could not create an invitation. Check the relay and retry."); }
  }
  function closePairing() {
    setPairing(false);
    requestAnimationFrame(() => document.getElementById("connect-invite")?.focus());
  }
  function stop() {
    relay?.stopRelay();
    setRelay(undefined);
    setPairError("");
    setSettings(false);
  }
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    if (pending) setMobile(true);
    else if (state?.computerInvite) setMobile(false);
  }, [pending, state?.computerInvite]);
  const expanded = settings;
  const showPairing = ready && (pending || pairing);
  if (!main) return null;
  const relaySettings = <RelaySettings open={expanded} toggle={() => setSettings(!expanded)} origin={relayUrl}
        setOrigin={value => { setRelayUrl(value); setError(""); }} name={label} setName={setLabel}
        desktopId={self?.id} paired={!!phones.length} running={!!relay} start={() => startRelay()} stop={stop} error={error}/>;
  return <>
    {connection && <Hosted key={session} relay={connection} observe={observe} bridge={bridge} sources={connectSources()}
      sharing={SharingControls} render={view => sharing ? createPortal(view, sharing) : null} />}
    {createPortal(<section id="connect-controls" className="mx-auto max-w-2xl px-3 pb-4 text-xs text-zinc-200 [overflow-wrap:anywhere] [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-sky-500 [&_button:active]:brightness-90 [&_button]:motion-reduce:transition-none">
      <header id="connect-header" className="flex items-center gap-2 py-3">
        <h2 id="connect-title" className="sr-only">Connect</h2>
        <div id="connect-summary" className="flex min-w-0 flex-1 items-center gap-2">
          <Monitor size={18} className="shrink-0 text-zinc-400"/>
          <div id="connect-desktop" className="min-w-0">
            <div id="connect-name-row" className="flex flex-wrap items-center gap-x-2">
              <strong id="connect-name" className="font-medium text-zinc-100">{label.trim() || "My desktop"}</strong>
              <span id="connect-state" role="status" className="flex items-center gap-1.5 text-zinc-400">
                {connecting ? <LoaderCircle size={12} className="motion-safe:animate-spin"/> :
                  <span id="connect-indicator" className={cn("size-1.5 shrink-0 rounded-full", ready ? "bg-emerald-400" : relay ? "bg-amber-400" : "bg-zinc-500")}/>}
                {ready ? "Relay connected" : status}
              </span>
            </div>
            {relayUrl ? <p id="connect-host" tabIndex={0} title={relayUrl} aria-label={relayUrl}
              className="truncate text-zinc-400 focus:whitespace-normal">{relayUrl.replace(/^https:\/\//, "")}</p>
              : <p id="connect-intro" className="mt-1 text-zinc-400">Use the same relay on each device to pair them.</p>}
          </div>
        </div>
        {ready && <Button id="connect-quick-stop" size="sm" variant="ghost" className="size-7 shrink-0 p-0"
          title="Stop relay" aria-label="Stop relay" onClick={stop}><Unplug size={14}/></Button>}
      </header>
      {!relay && !expanded && <Button id="connect-quick-start" size="sm" className="mb-3 w-full" variant="primary"
        disabled={!self} onClick={() => relayUrl ? startRelay() : setSettings(true)}>{relayUrl ? "Connect" : "Set up connection"}</Button>}
      {relay && !ready && <Button id="connect-recovery" size="sm" className="mb-3" onClick={() => failed ? startRelay(true) : stop()}>
        {failed ? "Retry" : connecting ? "Cancel" : "Stop"}
      </Button>}
      {notice && <p id="connect-notice" role="status">{notice}</p>}
      {error && !expanded && <p id="connect-summary-error" role="alert" className="text-red-400">{error}</p>}
      {!ready && relaySettings}
      <div id="connect-devices-area" hidden={!relay && !relayUrl && !phones.length && !exchange.devices.length}>
        <nav id="connect-device-types" aria-label="Device type" className="flex gap-4 border-b border-zinc-800">
          {([false, true] as const).map(phone => <button id={phone ? "connect-mobile-tab" : "connect-computers-tab"}
            key={String(phone)} type="button" aria-pressed={mobile === phone}
            aria-controls={phone ? "connect-mobile" : "connect-desktops"} onClick={() => setMobile(phone)}
            className={cn("flex min-w-0 items-center gap-1.5 border-b-2 py-2 font-medium",
              mobile === phone ? "border-sky-500 text-zinc-100" : "border-transparent text-zinc-400 hover:text-zinc-200")}>
            {phone ? <Smartphone size={14}/> : <Monitor size={14}/>}
            {phone ? "Phones & tablets" : "Computers"}
          </button>)}
        </nav>
        <div id="connect-desktops" hidden={mobile}>
          <ComputersView relay={relay} mobilePairing={!!pending || pairing} />
        </div>
        <div id="connect-mobile" hidden={!mobile}>
          <div id="connect-grants" ref={setSharing}/>
          <details id="connect-notifications" className="group border-t border-zinc-800">
            <summary id="connect-notifications-label" className="flex cursor-pointer list-none items-center gap-2 rounded py-3 hover:bg-zinc-800/50 focus-visible:outline-sky-500">
              <Bell size={16} className="shrink-0 text-zinc-400"/>
              <span id="connect-notifications-text" className="min-w-0 flex-1">
                <span id="connect-notifications-title" className="block font-medium">Chat notifications</span>
                <span id="connect-notifications-summary" role="status" className="block text-zinc-400">
                  {alerts ? `On · ${alertOptions.length - muted.length} of ${alertOptions.length} alerts` : "Off"}
                </span>
              </span>
              <ChevronRight size={14} className="shrink-0 text-zinc-400 group-open:rotate-90"/>
            </summary>
            <label id="connect-alerts-label" className="flex items-start gap-2 pb-3">
              <input id="connect-alerts" type="checkbox" checked={alerts} className="mt-0.5" onChange={e => {
                const enabled = e.currentTarget.checked;
                localStorage.setItem("relay.alerts", enabled ? "on" : "off");
                setAlerts(enabled);
              }}/>
              <span id="connect-alerts-text">Send chat notifications
                <span id="connect-alerts-hint" className="mt-1 block text-zinc-400">Shared chats only. Keep this desktop connected to the relay.</span>
              </span>
            </label>
            {alerts && <fieldset id="connect-alert-options" className="grid gap-1 pb-3 pl-5">
              <legend id="connect-alert-legend" className="sr-only">Chat notifications</legend>
              {alertOptions.map(([event, label]) =>
                <label id={"connect-label-"+event} key={event} className="flex min-h-6 items-center gap-2">
                  <input id={"connect-alert-" + event} type="checkbox" checked={!muted.includes(event)}
                    onChange={e => {
                      const enabled = e.currentTarget.checked;
                      localStorage.setItem("relay.alerts." + event, enabled ? "on" : "off");
                      setMuted(enabled ? muted.filter(item => item !== event) : [...muted, event]);
                    }}/>
                  {label}
                </label>)}
              <p id="connect-alert-status" role="status" className="mt-1 text-zinc-400">
                {!connection?.grant ? "Start sharing to send alerts. " : ""}
                {phones.length > 0 && `${phones.filter(phone => phone.subscription).length} of ${phones.length} devices subscribed. `}
                {phones.some(phone => !phone.subscription) && "Enable notifications in Companion settings on each device."}
              </p>
            </fieldset>}
          </details>
          {pairError && <p id="connect-pair-error" role="alert" className="text-red-400">{pairError}</p>}
          {showPairing && relay && (waiting && !pending ? <p id="connect-generating" role="status">Creating invitation…</p> :
            <PairDevice key={pending || offer?.token} relay={relay} access={sharingSummary(connection?.grant, true)}
              close={closePairing} refresh={invite} approve={() => {
                try { relay.approve(pending!); closePairing(); }
                catch { setPairError("Could not save this device. Check desktop storage and pair again."); closePairing(); }
              }}/>)}
          {(!!phones.length || ready) && <section id="connect-device-list" className="border-t border-zinc-800 py-3">
            <DeviceList phones={phones} connected={state?.connected ?? []} visible={!!target && mobile} revoke={revokeRelay}
              notification={ready ? notification : undefined}
              disconnect={key => relay?.disconnect(key)} rename={(key, name) => {
                if (relay) relay.rename(key, name);
                else savePhones(phones.map(p => p.key === key ? {...p, name} : p));
              }}/>
            {!phones.length && !showPairing && <div id="connect-empty" className="grid justify-items-center gap-1 py-4 text-center">
              <strong id="connect-empty-title" className="font-medium">No phones or tablets paired</strong>
              <p id="connect-empty-hint" className="text-zinc-400">Pair a phone or tablet to use Companion.</p>
            </div>}
            {ready && !showPairing && !state?.computerInvite && <Button id="connect-invite" size="sm" variant="primary" className="mt-2 w-full px-1"
              onClick={offer ? () => setPairing(true) : invite}><QrCode size={14}/>{offer ? "Show QR" : "Pair phone or tablet"}</Button>}
            {ready && !!phones.length && notification.feedback}
          </section>}
        </div>
      </div>
      {ready && relaySettings}
    </section>, root)}
  </>;
}
