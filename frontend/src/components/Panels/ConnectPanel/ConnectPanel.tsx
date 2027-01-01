import { useEffect, useState, type FormEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Monitor, QrCode, Settings, X } from "lucide-react";
import type { ConnectAccess, ConnectRequest, ConnectView } from "../../../../../types/git";
import { cn } from "@/lib/cn";
import { sameProject } from "@/lib/paths";
import { changeConnect, useConnect, watchConnect } from "@/lib/stores/connect";
import { useEditor } from "@/lib/stores/editor";
import { orderedProjects, useProjects } from "@/lib/stores/projects";
import { Button } from "../../Button";
import { DeviceRow } from "./DeviceRow";
import { Invite, Request } from "./PairDevice";

export const field = "h-7 w-full min-w-0 rounded border border-zinc-700 bg-zinc-900 px-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus-visible:outline-2 focus-visible:outline-sky-500";
const section = "grid min-w-0 gap-2 border-t border-zinc-800 py-3";
const title = "text-[13px] font-medium text-zinc-100";
const hint = "text-zinc-400";

const statuses = {
  off: "Off", connecting: "Connecting…", online: "Ready", offline: "Reconnecting…",
  unregistered: "Needs the relay key", failed: "Not connected",
};

/** Pairing and remote access, for this computer in both roles. The daemon owns everything it shows. */
export function ConnectPanel({ editor = false }: { editor?: boolean }) {
  const id = editor ? "connect-tab" : "connect";
  return <div id={id + "-panel"} tabIndex={-1} className="@container min-h-0 flex-1 overflow-auto outline-none">
    {getCurrentWindow().label === "main" ? <Connect id={id}/> :
      <p id={id + "-elsewhere"} className="p-3 text-xs text-zinc-400">Use Connect in the main window.</p>}
  </div>;
}

/** Runs one change at a time and keeps what went wrong next to its control. */
function useChange() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function change(request: ConnectRequest) {
    setBusy(true);
    setError("");
    const problem = await changeConnect(request);
    setBusy(false);
    setError(problem);
    return !problem;
  }
  return { busy, error, change, setError };
}

function Problem({ id, children }: { id: string; children?: string | null }) {
  return children ? <p id={id} role="alert" className="text-red-400">{children}</p> : null;
}

function Connect({ id }: { id: string }) {
  const view = useConnect(state => state.view);
  const error = useConnect(state => state.error);
  const [settings, showSettings] = useState(false);
  useEffect(watchConnect, []);
  if (!view) return <p id={id + "-starting"} role="status" className="p-3 text-xs text-zinc-400">{error || "Starting…"}</p>;
  return <div id={id + "-content"} className="mx-auto max-w-2xl px-3 pb-4 text-[12px] leading-[18px] text-zinc-200 [overflow-wrap:anywhere]">
    <header id={id + "-header"} className="flex items-center gap-2.5 py-3">
      <Monitor id={id + "-icon"} size={16} className="shrink-0 text-zinc-400"/>
      <div id={id + "-summary"} className="min-w-0 flex-1">
        <h2 id={id + "-name"} className="truncate text-[13px] font-medium text-zinc-100">{view.name}</h2>
        <p id={id + "-relay"} className={cn("truncate", hint)} title={view.relay || undefined}>
          {view.relay ? view.relay.replace(/^https?:\/\//, "") : "No relay yet"}
        </p>
      </div>
      {view.relay && <Button id={id + "-settings-toggle"} size="sm" variant="ghost" className={cn("size-7 shrink-0 p-0", settings && "bg-zinc-800 text-zinc-100")}
        title="Name and relay" aria-label="Name and relay" aria-expanded={settings} aria-controls={id + "-settings"}
        onClick={() => showSettings(shown => !shown)}><Settings id={id + "-settings-icon"} size={14}/></Button>}
    </header>
    <Problem id={id + "-error"}>{error}</Problem>
    {(settings || !view.relay) && <Setup id={id + "-settings"} view={view} close={() => showSettings(false)}/>}
    {view.request && <Request id={id + "-request"} request={view.request} access={view.invite?.access}/>}
    <Controller id={id + "-control"} view={view}/>
    <Agent id={id + "-host"} view={view}/>
  </div>;
}

function Setup({ id, view, close }: { id: string; view: ConnectView; close: () => void }) {
  const { busy, error, change } = useChange();
  const [name, setName] = useState(view.name);
  const [relay, setRelay] = useState(view.relay);
  const pinned = view.devices.some(device => device.role === "controller") && relay.trim().replace(/\/$/, "") !== view.relay;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (await change({ action: "configure", name, relay })) close();
  }
  return <form id={id} className="grid min-w-0 gap-2 border-t border-zinc-800 py-3" onSubmit={event => void save(event)}>
    {!view.relay && <p id={id + "-intro"}>Computers and phones meet at your relay. Enter the same address on each of them.</p>}
    <label id={id + "-relay-label"} className="grid gap-1">Relay address
      <input id={id + "-relay"} className={field} type="url" required placeholder="https://relay.example.org" spellCheck={false}
        value={relay} onChange={event => setRelay(event.target.value)}/>
    </label>
    <label id={id + "-name-label"} className="grid gap-1">Name of this computer
      <input id={id + "-name"} className={field} required maxLength={40} value={name} onChange={event => setName(event.target.value)}/>
    </label>
    {pinned && <p id={id + "-moved"} className="text-amber-400">Devices that control this computer stay on the old relay until you pair them again.</p>}
    <Problem id={id + "-error"}>{error}</Problem>
    <div id={id + "-actions"} className="flex gap-2">
      <Button id={id + "-save"} type="submit" size="sm" variant="primary" disabled={busy || !relay.trim() || !name.trim()}>Save</Button>
      {view.relay && <Button id={id + "-cancel"} size="sm" variant="ghost" onClick={close}>Cancel</Button>}
    </div>
  </form>;
}

/** This computer as the controller. */
function Controller({ id, view }: { id: string; view: ConnectView }) {
  const { busy, error, change, setError } = useChange();
  const [code, setCode] = useState("");
  const computers = view.devices.filter(device => device.role === "agent");
  const { joining } = view;
  const waiting = joining && !joining.closed;
  async function join(event: FormEvent) {
    event.preventDefault();
    if (await change({ action: "join", code: code.trim() })) setCode("");
  }
  return <section id={id} aria-labelledby={id + "-title"} className={section}>
    <h3 id={id + "-title"} className={title}>Control another computer</h3>
    {computers.map(device => <DeviceRow key={device.id} id={id + "-" + device.id} device={device}/>)}
    {waiting ? <div id={id + "-joining"} className="grid gap-2">
      <p id={id + "-joining-status"} role="status">{joining.match ? "Allow this computer on the other one if it shows the same code." : joining.status}</p>
      {joining.match && <code id={id + "-match"} className="text-center text-lg tracking-widest select-text">{joining.match}</code>}
      <Button id={id + "-cancel"} size="sm" className="justify-self-start" onClick={() => void change({ action: "cancelJoin" })}>Cancel</Button>
    </div> : <form id={id + "-form"} className="flex min-w-0 gap-2" onSubmit={event => void join(event)}>
      <input id={id + "-code"} className={field} aria-label="Pairing code or link" placeholder="Pairing code or link" autoComplete="off" spellCheck={false}
        value={code} onChange={event => { setCode(event.target.value); setError(""); }}/>
      <Button id={id + "-join"} type="submit" size="sm" className="shrink-0" disabled={busy || !code.trim()}>Connect</Button>
    </form>}
    <Problem id={id + "-error"}>{error || (joining?.closed && !joining.device ? joining.status : "")}</Problem>
    {!computers.length && !waiting && <p id={id + "-hint"} className={hint}>On that computer, turn on remote access and choose Pair a device.</p>}
  </section>;
}

/** This computer as the agent: what it shares, and with whom. */
function Agent({ id, view }: { id: string; view: ConnectView }) {
  const { busy, error, change, setError } = useChange();
  const project = useEditor(state => state.project);
  const devices = view.devices.filter(device => device.role === "controller");
  const pair = (access: ConnectAccess) => void change({ action: "pair", access });
  return <section id={id} aria-labelledby={id + "-title"} className={section}>
    <div id={id + "-heading"} className="flex min-w-0 items-center gap-2">
      <h3 id={id + "-title"} className={cn("min-w-0 flex-1", title)}>Remote access to this computer</h3>
      {view.hosting && <span id={id + "-status"} role="status" className={cn("flex shrink-0 items-center gap-1.5", hint)}>
        <span id={id + "-indicator"} className={cn("size-1.5 rounded-full", view.status === "online" ? "bg-emerald-400" : "bg-amber-400")}/>
        {statuses[view.status]}
      </span>}
      <button id={id + "-toggle"} type="button" role="switch" aria-labelledby={id + "-title"} aria-checked={view.hosting}
        disabled={busy || !view.relay} title={view.relay ? undefined : "Enter your relay's address first"}
        className={cn("inline-flex h-4 w-7 shrink-0 items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 disabled:opacity-40",
          view.hosting ? "border-sky-500 bg-sky-600" : "border-zinc-600 bg-zinc-800")}
        onClick={() => void change({
          action: "configure", hosting: !view.hosting,
          // The open project is what someone wants to reach. They can change the list below.
          ...(!view.hosting && !view.projects.length && project && { projects: [project] }),
        })}>
        <span id={id + "-thumb"} className={cn("size-2.5 rounded-full bg-white motion-safe:transition-transform", view.hosting ? "translate-x-3.5" : "translate-x-0.5")}/>
      </button>
    </div>
    <Problem id={id + "-error"}>{error || view.error}</Problem>
    {!view.hosting ? <p id={id + "-hint"} className={hint}>Work on this computer's projects from your phone or another computer.</p> : <>
      {view.status === "unregistered" && <Register id={id + "-register"} view={view}/>}
      <Projects id={id + "-projects"} view={view} change={change} report={setError}/>
      {devices.map(device => <DeviceRow key={device.id} id={id + "-" + device.id} device={device}/>)}
      {view.invite ? <Invite id={id + "-invite"} invite={view.invite} pair={pair} busy={busy}/> :
        <Button id={id + "-pair"} size="sm" variant="primary" className="justify-self-start" disabled={busy || view.status !== "online" || !view.projects.length}
          title={!view.projects.length ? "Share a project first" : undefined} onClick={() => pair("chat")}>
          <QrCode id={id + "-pair-icon"} size={14}/>Pair a device
        </Button>}
      <label id={id + "-login-label"} className="flex items-center gap-2">
        <input id={id + "-login"} type="checkbox" checked={view.login} disabled={busy}
          onChange={event => void change({ action: "state", login: event.target.checked })}/>
        Start when I log in
      </label>
      <p id={id + "-running"} className={hint}>Remote access stays on after you close ce-ade.</p>
    </>}
  </section>;
}

/** Only a computer that others control has to be known to the relay. */
function Register({ id, view }: { id: string; view: ConnectView }) {
  const { busy, error, change } = useChange();
  const [key, setKey] = useState("");
  const [copied, setCopied] = useState("");
  return <form id={id} className="grid min-w-0 gap-2 rounded-md border border-amber-500/40 p-2" onSubmit={event => {
    event.preventDefault();
    void change({ action: "configure", relayKey: key }).then(done => { if (done) setKey(""); });
  }}>
    <label id={id + "-label"} className="grid gap-1">Relay key
      <input id={id + "-key"} className={field} type="password" autoComplete="off" value={key} onChange={event => setKey(event.target.value)}/>
    </label>
    <p id={id + "-hint"} className={hint}>
      Enter your relay's COMPANION_ENROLLMENT_KEY once. ce-ade keeps a proof of it for this computer, not the key. You can also add this
      computer's ID to COMPANION_DESKTOP_IDS.
    </p>
    <Problem id={id + "-error"}>{error}</Problem>
    <div id={id + "-actions"} className="flex flex-wrap gap-2">
      <Button id={id + "-save"} type="submit" size="sm" variant="primary" disabled={busy || !key.trim()}>Register</Button>
      <Button id={id + "-copy"} size="sm" onClick={() => void writeText(view.id).then(() => setCopied("Copied"), () => setCopied(view.id))}>
        {copied || "Copy computer ID"}
      </Button>
    </div>
  </form>;
}

function Projects({ id, view, change, report }: {
  id: string; view: ConnectView; change: (request: ConnectRequest) => Promise<boolean>; report: (error: string) => void;
}) {
  const known = useProjects(state => state.projects);
  const others = orderedProjects(known).filter(project => !view.projects.some(path => sameProject(path, project.path)));
  const share = (projects: string[]) => change({ action: "configure", projects });
  async function choose(value: string) {
    try {
      const path = value === "browse" ? await open({ directory: true, multiple: false, title: "Share a project" }) : value;
      if (path) await share([...view.projects, path]);
    } catch (error) { report(String(error)); }
  }
  return <div id={id} className="grid min-w-0 gap-1">
    {view.projects.map((path, index) => <div id={id + "-" + index} key={path} className="flex min-w-0 items-center gap-2">
      <span id={id + "-path-" + index} className="min-w-0 flex-1 truncate" title={path}>{path}</span>
      <Button id={id + "-remove-" + index} size="xs" variant="ghost" title="Stop sharing" aria-label={"Stop sharing " + path}
        onClick={() => void share(view.projects.filter(item => item !== path))}><X id={id + "-remove-icon-" + index} size={13}/></Button>
    </div>)}
    <select id={id + "-add"} aria-label="Share a project" className={field} value="" onChange={event => void choose(event.target.value)}>
      <option id={id + "-add-none"} value="" disabled>Share a project…</option>
      {others.map(project => <option id={id + "-add-" + project.id} key={project.id} value={project.path}>{project.name}</option>)}
      <option id={id + "-add-browse"} value="browse">Choose a folder…</option>
    </select>
  </div>;
}
