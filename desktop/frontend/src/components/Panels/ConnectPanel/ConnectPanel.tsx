import { useEffect, useState, type FormEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { ChevronDown, Folder, FolderOpen, FolderPlus, Monitor, QrCode, Settings, X } from "lucide-react";
import type { ConnectAccess, ConnectRequest, ConnectView } from "../../../../../types/git";
import { cn } from "@/lib/cn";
import { sameProject } from "@/lib/paths";
import { changeConnect, localProjectPaths, useConnect, watchConnect } from "@/lib/stores/connect";
import { useEditor } from "@/lib/stores/editor";
import { orderedProjects, useProjects } from "@/lib/stores/projects";
import { Button } from "../../Button";
import { Combobox } from "../../Combobox";
import { DeviceRow } from "./DeviceRow";
import { Invite, Request } from "./PairDevice";

export const field = "h-7 w-full min-w-0 rounded border border-zinc-700 bg-zinc-900 px-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus-visible:outline-2 focus-visible:outline-sky-500";
const section = "grid min-w-0 gap-2 border-t border-zinc-800 py-3";
const title = "text-[13px] font-medium text-zinc-100";
const hint = "text-zinc-400";

const statuses = {
  off: "Off", connecting: "Connecting…", online: "Ready", offline: "Reconnecting…",
  unregistered: "Needs relay approval", failed: "Not connected",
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
        title="Name, relay and Companion" aria-label="Name, relay and Companion" aria-expanded={settings} aria-controls={id + "-settings"}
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
  const [companion, setCompanion] = useState(view.companion ?? "");
  const pinned = view.devices.some(device => device.role === "controller") && relay.trim().replace(/\/$/, "") !== view.relay;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (await change({ action: "configure", name, relay, companion })) close();
  }
  return <form id={id} className="grid min-w-0 gap-2 border-t border-zinc-800 py-3" onSubmit={event => void save(event)}>
    {!view.relay && <p id={id + "-intro"}>Use the same relay on both computers. For phone pairing, add your trusted Companion site.</p>}
    <label id={id + "-relay-label"} className="grid gap-1">Relay address
      <input id={id + "-relay"} className={field} type="url" required placeholder="https://relay.example.org" spellCheck={false}
        value={relay} onChange={event => setRelay(event.target.value)}/>
    </label>
    <label id={id + "-companion-label"} className="grid gap-1">Companion site (optional)
      <input id={id + "-companion"} className={field} type="url" placeholder="https://phone.example.org" spellCheck={false}
        aria-describedby={id + "-companion-hint"} value={companion} onChange={event => setCompanion(event.target.value)}/>
    </label>
    <p id={id + "-companion-hint"} className={hint}>QR links open this site. Use a trusted address separate from the relay.</p>
    <label id={id + "-name-label"} className="grid gap-1">Name of this computer
      <input id={id + "-name"} className={field} required maxLength={40} value={name} onChange={event => setName(event.target.value)}/>
    </label>
    <ComputerId id={id + "-copy"} value={view.id}/>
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
      <p id={id + "-joining-status"} role="status">{joining.confirm ? "Continue only if you compared this code and approved it on the other computer." : joining.match ? "Allow this computer on the other one if it shows the same code." : joining.status}</p>
      {joining.match && <code id={id + "-match"} className="text-center text-lg tracking-widest select-text">{joining.match}</code>}
      {joining.confirm && joining.match && <Button id={id + "-confirm"} size="sm" variant="primary" disabled={busy}
        onClick={() => void change({ action: "confirmJoin", match: joining.match! })}>Codes match</Button>}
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
  const projects = useProjects(state => state.projects);
  const loaded = useProjects(state => state.loaded);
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
        disabled={busy || !view.relay || (!view.hosting && view.shareAll && !loaded)} title={view.relay ? undefined : "Enter your relay's address first"}
        className={cn("inline-flex h-4 w-7 shrink-0 items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 disabled:opacity-40",
          view.hosting ? "border-sky-500 bg-sky-600" : "border-zinc-600 bg-zinc-800")}
        onClick={() => void change({
          action: "configure", hosting: !view.hosting,
          // The open project is what someone wants to reach. They can change the list below.
          ...(!view.hosting && !view.shareAll && !view.projects.length && project && { projects: [project] }),
          ...(!view.hosting && view.shareAll && { shareAll: true, localProjects: localProjectPaths(projects) }),
        })}>
        <span id={id + "-thumb"} className={cn("size-2.5 rounded-full bg-white motion-safe:transition-transform", view.hosting ? "translate-x-3.5" : "translate-x-0.5")}/>
      </button>
    </div>
    <Problem id={id + "-error"}>{error || view.error}</Problem>
    {!view.hosting ? <p id={id + "-hint"} className={hint}>Work on this computer's projects from your phone or another computer.</p> : <>
      {view.status === "unregistered" && <Register id={id + "-register"} view={view}/>}
      <Projects id={id + "-projects"} view={view} busy={busy} change={change} report={setError}/>
      <div id={id + "-controllers-heading"} className="mt-[10px] flex min-w-0 items-center justify-between gap-2">
        <h4 id={id + "-controllers-title"} className="font-medium text-zinc-100">Connected Controllers</h4>
        {!view.invite && <Button id={id + "-pair"} size="sm" variant="primary" className="shrink-0" disabled={busy || view.status !== "online" || !view.projects.length}
          title={!view.projects.length ? "Share a project first" : undefined} onClick={() => pair("phone")}>
          <QrCode id={id + "-pair-icon"} size={14}/>Pair a device
        </Button>}
      </div>
      {view.invite && <Invite id={id + "-invite"} invite={view.invite} pair={pair} busy={busy}/>}
      {devices.map(device => <DeviceRow key={device.id} id={id + "-" + device.id} device={device}/>)}
      <div id={id + "-startup"} className="m-[10px] grid min-w-0 justify-items-center gap-1 text-center">
        <label id={id + "-login-label"} className="flex items-center gap-2">
          <input id={id + "-login"} type="checkbox" checked={view.login} disabled={busy}
            onChange={event => void change({ action: "state", login: event.target.checked })}/>
          Start when I log in
        </label>
        <p id={id + "-running"} className={hint}>Remote access stays on after you close ce-ade.</p>
      </div>
    </>}
  </section>;
}

function ComputerId({ id, value }: { id: string; value: string }) {
  const [result, setResult] = useState<"copied" | "manual">();
  return <>
    <Button id={id} type="button" size="sm" className="justify-self-start" title={value}
      onClick={() => void writeText(value).then(() => setResult("copied"), () => setResult("manual"))}>
      {result === "copied" ? "Copied" : "Copy computer ID"}
    </Button>
    {result === "manual" && <code id={id + "-value"} tabIndex={0} className="min-w-0 break-all select-all">{value}</code>}
  </>;
}

function Register({ id, view }: { id: string; view: ConnectView }) {
  const { busy, error, change } = useChange();
  return <div id={id} className="grid min-w-0 gap-2">
    <p id={id + "-hint"} className={hint}>
      Ask the relay operator to add this computer’s ID to the list of allowed computers, then retry.
    </p>
    <div id={id + "-actions"} className="flex flex-wrap gap-2">
      <ComputerId id={id + "-copy"} value={view.id}/>
      <Button id={id + "-retry"} size="sm" disabled={busy} onClick={() => void change({ action: "configure" })}>
        {busy ? "Connecting…" : "Retry"}
      </Button>
    </div>
    <Problem id={id + "-error"}>{error}</Problem>
  </div>;
}

function projectOption(path: string, label: string, id: string) {
  if (path === "browse") return <>
    <FolderOpen id={id + "-icon"} aria-hidden size={15} className="shrink-0 text-zinc-400"/>
    <span id={id + "-label"} className="text-[12px] font-medium">{label}</span>
  </>;
  return <>
    <Folder id={id + "-icon"} aria-hidden size={15} className="shrink-0 text-zinc-400"/>
    <span id={id + "-details"} title={path} className="grid w-0 grow gap-0.5">
      <span id={id + "-label"} className="truncate text-[12px] font-medium">{label}</span>
      <span id={id + "-path"} className="truncate text-left text-[11px] text-zinc-400 [direction:rtl]">
        <bdi id={id + "-location"} dir="ltr">{path}</bdi>
      </span>
    </span>
  </>;
}

function Projects({ id, view, busy, change, report }: {
  id: string; view: ConnectView; busy: boolean; change: (request: ConnectRequest) => Promise<boolean>; report: (error: string) => void;
}) {
  const known = useProjects(state => state.projects);
  const loaded = useProjects(state => state.loaded);
  const syncError = useConnect(state => state.projectSyncError);
  const shareAll = !!view.shareAll;
  const [showList, setShowList] = useState(!shareAll);
  useEffect(() => {
    setShowList(!shareAll);
  }, [shareAll]);
  const local = localProjectPaths(known);
  const others = orderedProjects(known).filter(project => project.localPath && !view.projects.some(path => sameProject(path, project.path)));
  const listOpen = showList && view.projects.length > 0;
  const share = (projects: string[]) => change({ action: "configure", projects });
  async function choose(value: string) {
    try {
      const path = value === "browse" ? await open({ directory: true, multiple: false, title: "Share a project" }) : value;
      if (path && await share([...view.projects, path])) setShowList(true);
    } catch (error) { report(String(error)); }
  }
  return <div id={id} className="mt-[10px] grid min-w-0 gap-1">
    <div id={id + "-heading"} className="flex min-w-0 items-center justify-between gap-2">
      <h4 id={id + "-label"} className="font-medium text-zinc-100">Projects</h4>
      <Button id={id + "-toggle"} size="xs" variant="ghost" disabled={!view.projects.length}
        className="size-6 shrink-0 p-0 text-zinc-400 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500"
        title={!view.projects.length ? "No shared projects" : listOpen ? "Hide projects" : "Show projects"}
        aria-label={!view.projects.length ? "No shared projects" : listOpen ? "Hide projects" : "Show projects"}
        aria-expanded={listOpen} aria-controls={listOpen ? id + "-list" : undefined}
        onClick={() => setShowList(shown => !shown)}>
        <ChevronDown id={id + "-toggle-icon"} aria-hidden size={14}
          className={cn("motion-safe:transition-transform", !listOpen && "-rotate-90")}/>
      </Button>
    </div>
    <label id={id + "-all-label"} className="flex items-center gap-2">
      <input id={id + "-all"} type="checkbox" checked={shareAll} disabled={busy || !loaded || view.shareAll === undefined}
        aria-describedby={id + "-hint"} onChange={event => void change(event.target.checked
          ? { action: "configure", shareAll: true, localProjects: local }
          : { action: "configure", shareAll: false })}/>
      Share all projects
    </label>
    {view.shareAll && loaded && local.length > view.projects.length &&
      <p id={id + "-skipped"} className={hint}>Unavailable, duplicate or protected folders are skipped.</p>}
    {view.shareAll && syncError && <Problem id={id + "-sync-error"}>{"Sharing may be out of date. Retrying… " + syncError}</Problem>}
    {!view.shareAll && <Combobox id={id + "-add"} aria-label="Share a project" value="" placeholder="Share a project…"
      className="mt-1 h-8 w-full text-[12px] font-normal" searchable={others.length > 0} searchLabel="Search projects"
      placeholderIcon={<FolderPlus id={id + "-add-icon"} aria-hidden size={15} className="shrink-0 text-zinc-400"/>}
      renderOption={projectOption} onValueChange={value => void choose(value)}>
      {others.map(project => <option id={id + "-add-" + project.id} key={project.id} value={project.path}>{project.name}</option>)}
      <option id={id + "-add-browse"} value="browse">Choose a folder…</option>
    </Combobox>}
    {listOpen && <div id={id + "-list"} className="grid min-w-0 gap-1">
      {view.projects.map((path, index) => <div id={id + "-" + index} key={path} className="flex min-w-0 items-center gap-2">
        <span id={id + "-path-" + index} className="min-w-0 flex-1 truncate text-left [direction:rtl] focus-visible:whitespace-normal focus-visible:outline-sky-500" tabIndex={0} title={path}>
          <bdi id={id + "-folder-" + index} dir="ltr">{path}</bdi>
        </span>
        {!view.shareAll && <Button id={id + "-remove-" + index} disabled={busy} size="xs" variant="ghost" title="Stop sharing" aria-label={"Stop sharing " + path}
          onClick={() => void share(view.projects.filter(item => item !== path))}><X id={id + "-remove-icon-" + index} size={13}/></Button>}
      </div>)}
    </div>}
  </div>;
}
