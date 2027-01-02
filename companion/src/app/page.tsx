"use client";
import Image from "next/image";
import { Activity, useEffect, useEffectEvent, useRef, useState } from "react";
import { useConfirm } from "../components/ConfirmDialog";
import { PairScanner } from "../components/PairScanner";
import { CompanionShell } from "../components/CompanionShell";
import { WorkspacePane } from "../components/WorkspacePane";
import { openComputer } from "../lib/feed";
import { allComputers, combinedComputers, computerItems, type ComputerLink } from "../lib/computer-list";
import { useInstalledMobileApp } from "../hooks/useInstalledMobileApp";
import { identity, invitation, pair, relayOrigin, validComputer, type Computer, type Invitation } from "../lib/relay";
import { linkPush, unlinkPush, setPush, takeNotificationTarget, updateAppBadge, forgetNotificationTarget } from "../lib/push";
import { forgetComputerData } from "../lib/forget";
import { watchBuild, type UpdateState } from "../lib/updates";
import { UpdateBanner, UpdateContext } from "../components/CompanionUpdates";

const storage = "computers.v6", last = "computers.last.v6";
function computers(): Computer[] {
  try {
    const saved = JSON.parse(localStorage.getItem(storage) ?? "[]");
    return Array.isArray(saved) ? saved.filter(validComputer) : [];
  } catch { return []; }
}
type Pairing = { status: string; match?: string; failed: boolean; confirm?: () => void };

export default function Page(){
  const { active: mobile, installed } = useInstalledMobileApp();
  const [saved,setSaved]=useState<Computer[]>([]);
  const confirm=useConfirm();
  function requestForget(id:string){
    const desktop=saved.find(pc=>pc.owner===id);
    void confirm({
      title:"Forget "+(desktop?.name || "Desktop")+"?",
      description:"This removes the desktop from this device. You’ll need to pair again to reconnect. Desktop history stays intact.",
      confirmLabel:"Forget desktop",
      danger:true,
    }).then(ok=>{if(ok)forget(id);});
  }
  const [code,setCode]=useState("");
  // Someone opened a link from a computer. Nothing connects before they agree.
  const [invite, setInvite] = useState<Invitation>();
  const [pairing, setPairing] = useState<Pairing>();
  const cancelPairing = useRef<(() => void) | undefined>(undefined);
  const [name,setName]=useState("My phone");
  const [current,select]=useState("");
  const [returnTo,setReturnTo]=useState("");
  const [openChat,setOpenChat]=useState<{owner:string;chat:string;tab?:number}>();
  const [links, setLinks] = useState<Record<string, ComputerLink>>({});
  const sessions = useRef(new Map<string, ReturnType<typeof openComputer>>());
  // Drafts can live in inactive desktops and chats with no mounted input.
  const edited = useRef(false);
  const deferUpdateUntil = useRef(0);
  const watcher = useRef<ReturnType<typeof watchBuild> | null>(null);
  const [update, setUpdate] = useState<UpdateState>();
  const [dismissed, setDismissed] = useState<string>();
  const approveUpdate = useEffectEvent(async (manual: boolean) => {
    if (document.querySelector("dialog:modal")) return false;
    const busy = !!code || !!invite || (!!pairing && !pairing.failed) || !!document.querySelector("video");
    const needsConfirmation = busy || edited.current;
    if (!manual) return !needsConfirmation && Date.now() >= deferUpdateUntil.current &&
      !document.activeElement?.matches("input, textarea, select");
    if (!needsConfirmation) return true;
    const ok = await confirm({
      title: "Update Companion?",
      description: busy ? "Reloading interrupts pairing and clears unsent drafts on this device."
        : "Reloading clears unsent drafts on this device.",
      confirmLabel: "Reload",
      cancelLabel: "Later",
      danger: true,
    });
    if (!ok) deferUpdateUntil.current = Date.now() + 30 * 60_000;
    return ok;
  });
  useEffect(() => {
    const build = document.documentElement.dataset.build;
    if (!build) return;
    const active = watchBuild(build, manual => approveUpdate(manual), setUpdate);
    watcher.current = active;
    return () => { active.stop(); watcher.current = null; };
  }, []);
  function remove(id: string) {
    if (id === current) void updateAppBadge(0);
    sessions.current.get(id)?.stop();
    sessions.current.delete(id);
    unlinkPush(id);
    setLinks(old => { const next = { ...old }; delete next[id]; return next; });
  }
  function forget(id:string){
    if(!id){
      if (!current) void updateAppBadge(0);
      for(const pc of computers())release(pc.owner);
      localStorage.setItem(storage,"[]");
      localStorage.removeItem(last);
      setSaved([]);
      select("");
      setReturnTo("");
      return;
    }
    const next=computers().filter(pc=>pc.owner!==id);
    localStorage.setItem(storage,JSON.stringify(next));
    if(localStorage.getItem(last)===id)localStorage.removeItem(last);
    release(id);
    setSaved(next);
    if (current === allComputers && (next.length < 2 || !sessions.current.size)) {
      select(sessions.current.keys().next().value ?? "");
      if (!sessions.current.size) void updateAppBadge(0);
    } else if (current === id) select("");
    if(returnTo===id)setReturnTo("");
  }
  // The desktop keeps a push subscription until this session tells it otherwise, so the
  // session closes only after that request or a short wait. Then nothing of the computer stays here.
  function release(id: string) {
    if (id === current) void updateAppBadge(0);
    const session = sessions.current.get(id);
    sessions.current.delete(id);
    setLinks(old => { const next = { ...old }; delete next[id]; return next; });
    const cleared = setPush(id, false).catch(() => {});
    void Promise.race([cleared, new Promise(resolve => setTimeout(resolve, 3000))]).finally(() => {
      session?.stop();
      // Pairing again in the meantime starts fresh data that must stay.
      if (sessions.current.has(id) || computers().some(pc => pc.owner === id)) return;
      unlinkPush(id);
      forgetComputerData(localStorage, id);
      void forgetNotificationTarget(id);
    });
  }
  function chooseComputer(id: string, tab: number) {
    if (!id) {
      // Only this explicit choice starts all sessions. Never reconnect a computer
      // just because a snapshot arrived after a manual disconnect.
      for (const pc of saved) ensureConnected(pc);
      select(allComputers);
    } else {
      const pc = saved.find(pc => pc.owner === id);
      if (!pc) return;
      connect(pc);
    }
    setOpenChat({ owner: id || allComputers, chat: "", tab });
  }
  function connect(computer: Computer) {
    select(computer.owner);
    localStorage.setItem(last, computer.owner);
    ensureConnected(computer);
  }
  function ensureConnected(computer: Computer) {
    const id = computer.owner;
    if (sessions.current.has(id)) return;
    let alerts = false;
    const session = openComputer({ computer, name: name.trim() || "My phone", update(view) {
      if (sessions.current.get(id) !== session) return;
      setLinks(old => ({ ...old, [id]: { client: session.client, view } }));
      const { online } = view.feed, key = view.shared?.pushKey;
      if (online && key && !alerts) {
        alerts = true;
        linkPush(id, key, async subscription => { await view.session?.client.call("notifications", { subscription }); });
      } else if (!online && alerts) {
        alerts = false;
        unlinkPush(id);
      }
    } });
    sessions.current.set(id, session);
    setLinks(old => ({ ...old, [id]: { client: session.client } }));
  }
  function stopPairing() {
    cancelPairing.current?.();
    cancelPairing.current = undefined;
    setPairing(undefined);
  }
  function join(invitation: Invitation) {
    stopPairing();
    setInvite(undefined);
    setPairing({ status: "Connecting…", failed: false });
    let active = true;
    let cancel: (() => void) | undefined;
    cancelPairing.current = () => { active = false; cancel?.(); };
    void identity().then(self => {
      if (!active) return;
      cancel = pair({ self, name: name.trim() || "My phone", origin: relayOrigin, invitation,
        update: state => { if (active) setPairing(state); },
        paired(computer) {
          if (!active) return;
          const list = [computer, ...computers().filter(other => other.owner !== computer.owner)];
          localStorage.setItem(storage, JSON.stringify(list));
          setSaved(list);
          stopPairing();
          setCode("");
          setReturnTo("");
          remove(computer.owner);
          connect(computer);
        } });
    }).catch(() => {
      if (active) setPairing({ status: "Use HTTPS and allow this website to store data on the device.", failed: true });
    });
  }
  const resume = useEffectEvent((computer: Computer) => connect(computer));
  useEffect(()=>{
    let active = true;
    let notices = 0;
    function openNotice(owner: string, chat: unknown) {
      notices++;
      deferUpdateUntil.current = Math.max(deferUpdateUntil.current, Date.now() + 60_000);
      const pc = computers().find(x => x.owner === owner);
      if (!pc) {
        setOpenChat(undefined);
        select("");
        return;
      }
      setOpenChat({owner, chat: typeof chat === "string" && chat.length <= 128 ? chat : ""});
      resume(pc);
    }
    queueMicrotask(async () => {
      if (!active) return;
      const launchWindow = window as Window & { __companionLaunchHref?: string };
      const launched = launchWindow.__companionLaunchHref ?? location.href;
      delete launchWindow.__companionLaunchHref;
      const link = invitation(launched, location.origin);
      if (location.hash) history.replaceState(null, "", "/");
      if (link) setInvite(link);
      // Discard old connection lists, including the v4 protocol’s v5 storage keys.
      for (const key of ["relay.computers.v3", "relay.last.v3", "computers.v4", "computers.last.v4", "computers.v5", "computers.last.v5"]) localStorage.removeItem(key);
      const list = computers();
      setSaved(list);
      const params = new URLSearchParams(location.search);
      const target = params.get("desktop");
      if (target) history.replaceState(history.state, "", "/");
      const pending = await takeNotificationTarget();
      if (!active || notices || link) return;
      if (target) return openNotice(target, params.get("chat"));
      if (pending) return openNotice(pending.owner, pending.chat);
      const pc = list.find(x => x.owner === localStorage.getItem(last));
      if (pc) resume(pc);
    });
    const onNotice = (event: MessageEvent) => {
      const data = event.data;
      if (data?.kind !== "open-chat" || typeof data.owner !== "string") return;
      void takeNotificationTarget();
      openNotice(data.owner, data.chat);
    };
    // A suspended app can resume without reloading or receiving the worker message.
    const onVisible = async () => {
      if (document.visibilityState !== "visible") return;
      const before = notices;
      const pending = await takeNotificationTarget();
      if (active && pending && before === notices) openNotice(pending.owner, pending.chat);
    };
    document.addEventListener("visibilitychange", onVisible);
    navigator.serviceWorker?.addEventListener("message", onNotice);
    const pool=sessions.current;
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisible);
      navigator.serviceWorker?.removeEventListener("message", onNotice);
      for (const connection of pool.values()) connection.stop();
      pool.clear();
      cancelPairing.current?.();
    };
  },[]);
  function home() {
    stopPairing();
    setInvite(undefined);
    setCode("");
  }
  async function leave() {
    remove(current);
    localStorage.removeItem(last);
    select(returnTo);
    setReturnTo("");
    home();
  }
  async function disconnect(id: string) {
    if (!id) {
      for (const key of [...sessions.current.keys()]) remove(key);
      localStorage.removeItem(last);
      select("");
      return;
    }
    remove(id);
    if (localStorage.getItem(last) === id) localStorage.removeItem(last);
    if (current === allComputers && !sessions.current.size) {
      void updateAppBadge(0);
      select("");
    } else if (current === id) select([...sessions.current.keys()][0] ?? "");
  }
  const items = computerItems(saved, links);
  // Retain drafts in the inactive scope without sorting every computer's chats in the background.
  const combined = items.length > 1 && Object.keys(links).length
    ? combinedComputers(current === allComputers ? items : [], links) : undefined;
  const scopes: Record<string, ComputerLink> = combined ? { ...links, [allComputers]: combined } : links;
  const link = scopes[current];
  return <UpdateContext.Provider value={update ? {
    ...update,
    check: () => { setDismissed(undefined); void watcher.current?.check(); },
    apply: () => void watcher.current?.apply(),
    dismissed: dismissed === update.available?.build,
    dismiss: () => {
      setDismissed(update.available?.build);
      deferUpdateUntil.current = Date.now() + 30 * 60_000;
    },
  } : null}>
  <div className="companion" data-mobile={mobile} data-installed={installed}
    onClickCapture={() => { deferUpdateUntil.current = Math.max(deferUpdateUntil.current, Date.now() + 20_000); }}
    onInputCapture={() => { edited.current = true; }}>
    {!link && <UpdateBanner />}
    {Object.entries(scopes).map(([owner, { client, view }]) => {
      const aggregate = owner === allComputers ? combined : undefined;
      const feed = aggregate?.feed ?? view?.feed ?? { me: owner, online: false, peers: [], threads: [], commands: [] };
      return <Activity key={owner} mode={owner === current ? "visible" : "hidden"}>
        <CompanionShell client={client} feed={feed} error={feed.online ? "" : view?.status ?? "Connecting…"} disconnect={disconnect}
          forget={forget} leave={leave}
          files={view?.shared && view.shared.files !== "none" && <WorkspacePane owner={owner} view={view} />}
          openChat={openChat?.owner === owner ? openChat.chat : undefined}
          openTab={openChat?.owner === owner ? openChat.tab : undefined}
          onOpenChat={() => setOpenChat(latest => latest === openChat ? undefined : latest)}
          onAddDesktop={() => { setReturnTo(owner); select(""); }}
          picker={{ owner, current, items, choose: chooseComputer, sources: aggregate?.sources }} />
      </Activity>;
    })}
    {!link && <section id="companion-computers" className="welcome computers">
      <header id="companion-welcome" className="grid justify-items-center gap-2 text-center mb-0">
        <Image id="companion-logo" src="/icons/192.png" alt="" width={64} height={64} className="rounded-xl" unoptimized />
        <h1 id="companion-welcome-title">{returnTo || !saved.length ? "Add a computer" : "My computers"}</h1>
      </header>
      {pairing && !pairing.failed ? <>
        <p id="pairing-status" role="status">{pairing.status}</p>
        {pairing.match && <strong id="pairing-match" className="text-center font-mono text-2xl tracking-widest">{pairing.match}</strong>}
        {pairing.confirm && <button id="pairing-confirm" className="primary" onClick={pairing.confirm}>Codes match</button>}
        <button id="pairing-cancel" onClick={stopPairing}>Cancel</button>
      </> : <>
        {!returnTo && saved.map(pc => <div id={"computer-" + pc.owner} key={pc.owner}>
          <button id={"computer-open-" + pc.owner} onClick={() => connect(pc)}>{pc.name}</button>{" "}
          <button id={"computer-forget-" + pc.owner} aria-haspopup="dialog" onClick={() => requestForget(pc.owner)}>Forget</button>
        </div>)}
        {pairing && <p id="pairing-error" role="alert">{pairing.status}</p>}
        <label id="phone-name-label">Phone name <input id="phone-name" maxLength={40} value={name} onChange={e => setName(e.target.value)} /></label>
        {invite ? <>
          <p id="invitation-status">A computer{"computer" in invite ? <> (<code className="font-mono">{invite.computer.owner.slice(0, 12)}</code>)</> : ""} invited this phone. Connect only if the link or QR code came from your own computer.</p>
          <button id="invitation-connect" className="primary" disabled={!name.trim()} onClick={() => join(invite)}>Connect</button>
          <button id="invitation-clear" className="scan" onClick={() => setInvite(undefined)}>Not now</button>
        </> : <>
          <PairScanner accept={join}>
            <label id="pairing-code-label" className="grid-cols-1">Pairing code <input id="pairing-code" className="min-w-0 min-h-11" inputMode="numeric" autoComplete="off"
              maxLength={11} value={code} onChange={e => setCode(e.target.value)} /></label>
          </PairScanner>
          <button id="pairing-start" disabled={!name.trim() || !invitation(code)} onClick={() => join(invitation(code)!)}>Connect</button>
          <p id="pairing-help">On the computer, open <strong id="pairing-help-panel">Connect</strong> and choose <strong id="pairing-help-action">Pair a device</strong>. Scan its QR code or type its nine digits.</p>
        </>}
        {returnTo && <button id="add-computer-cancel" className="scan" onClick={() => { select(returnTo); setReturnTo(""); home(); }}>Cancel</button>}
      </>}
    </section>}
  </div>
  </UpdateContext.Provider>;
}
