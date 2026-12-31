import { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Button } from "@/components/Button";
import { workspaceHost } from "@/lib/git-client";
import type { WorkspaceHostRequest, WorkspaceHostSettings, WorkspaceHostStatus } from "../../../../../types/git";
import { hostLink } from "../../../../../companion/src/lib/host-invite";
import { qrPath, qrSize } from "./qr";

const field = "h-7 w-full min-w-0 rounded border border-zinc-700 bg-zinc-900 px-2 text-xs text-zinc-100";
const rights = {
  agents: "Control agents", approve: "Approve actions", read: "Read files and diffs",
  write: "Edit worktrees", main: "Edit original folder", tasks: "Run named tasks",
  terminal: "Full host shell", commit: "Stage and commit", merge: "Merge into Main", publish: "Publish branches",
  sync: "Fetch and pull managed branches", discard: "Discard clean workspaces",
  language: "Run language servers on host",
};
type Right = keyof typeof rights;

function permits(settings: WorkspaceHostSettings, key: Right) {
  if (key === "read") return settings.files !== "none";
  if (key === "write" || key === "main") return settings.files === "write";
  if (key === "terminal") return settings.execution.terminal;
  if (key === "language") return settings.execution.terminal && settings.files !== "none";
  if (key === "tasks") return !!settings.execution.tasks.length;
  if (key === "agents" || key === "approve") return true;
  return settings.git[key];
}

export function WorkspaceHosting({ origin, name, request = workspaceHost }: {
  origin: string; name: string; request?: typeof workspaceHost;
}) {
  const [visible, show] = useState(false);
  const [host, setHost] = useState<WorkspaceHostStatus>();
  const [settings, setSettings] = useState<WorkspaceHostSettings>({
    name, origin, projects: [], edit: false, files: "none",
    git: { commit: false, merge: false, publish: false }, execution: { tasks: [], terminal: false },
  });
  const [tasks, setTasks] = useState("");
  const [scope, setScope] = useState("");
  const [allow, setAllow] = useState<Right[]>([]);
  const [offer, setOffer] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const enrollment = useRef<HTMLInputElement>(null);
  const pending = useRef<"poll" | "action" | undefined>(undefined);
  const generation = useRef(0);
  const initialized = useRef(false);
  const link = useMemo(() => offer ? hostLink(offer) : "", [offer]);
  const path = useMemo(() => link ? qrPath(link) : null, [link]);
  const active = host?.running;
  const enabled = host?.settings;
  function configure(next: Partial<WorkspaceHostSettings>) {
    setSettings(old => ({ ...old, ...next }));
  }
  async function invokeHost(command: WorkspaceHostRequest, background = false) {
    if (pending.current === "action" || (pending.current && background)) return;
    const sequence = ++generation.current;
    pending.current = background ? "poll" : "action";
    if (!background) { setBusy(true); setError(""); }
    try {
      const result = await request(command);
      if (sequence !== generation.current) return;
      if (!initialized.current || command.action === "start") {
        initialized.current = true;
        if (result.settings) {
          setSettings(result.settings);
          setTasks(result.settings.execution.tasks.join(", "));
        } else configure({ origin, name });
      }
      if (command.action === "start" || command.action === "stop") {
        setScope("");
        setAllow([]);
      }
      if (result.token) { setOffer(result.token); setCopied(false); }
      else if (!result.ready || command.action === "revoke" || result.invitationPending === false) setOffer("");
      setHost(result);
      if (!background || result.error) setError(result.error ?? "");
      if (!background) setConfirm("");
    } catch (err) { if (generation.current === sequence) setError(String(err)); }
    finally {
      if (generation.current === sequence) pending.current = undefined;
      if (!background) setBusy(false);
    }
  }
  useEffect(() => {
    if (!visible) { setOffer(""); return; }
    void invokeHost({ action: "status" });
    const timer = setInterval(() => {
      if (!document.hidden && !pending.current) void invokeHost({ action: "status" }, true);
    }, 6000);
    return () => clearInterval(timer);
  }, [visible]);
  useEffect(() => {
    if (!offer) return;
    const timer = setTimeout(() => setOffer(""), 300000);
    return () => clearTimeout(timer);
  }, [offer]);
  async function addFolder() {
    try {
      const project = await open({ directory: true, multiple: false, title: "Share a host project" });
      if (project && !settings.projects.includes(project)) configure({ projects: [...settings.projects, project] });
    } catch (err) { setError(String(err)); }
  }
  async function copy(value: string) {
    try { await writeText(value); setCopied(true); }
    catch { setError("Could not copy. Select the text manually."); }
  }
  const project = scope.startsWith("p:") ? scope.slice(2) : "";
  const selected = project ? enabled?.projects.includes(project) : host?.workspaces.some(w => w.id === scope);
  return <details id="host-controls" className="min-w-0 border-t border-zinc-800"
    onToggle={e => show(e.currentTarget.open)}>
    <summary id="host-controls-title" className="cursor-pointer py-3 font-medium">
      Host workspaces on this computer{host && " · " + host.status}
    </summary>
    {visible && <section id="host-control-body" className="grid min-w-0 gap-3 pb-3" aria-busy={busy}>
      {error && <div id="host-owner-error" role="alert" className="text-red-400">{error}{" "}
        <Button id="host-owner-refresh" size="xs" disabled={busy} onClick={() => void invokeHost({ action: "status" })}>Refresh</Button>
      </div>}
      {busy && <p id="host-owner-busy" role="status">Contacting the local host…</p>}
      {host && <>
        <div id="host-public" className="grid min-w-0 gap-1">
          <span id="host-public-label" className="text-zinc-400">Public host ID</span>
          <code id="host-public-id" className="select-text break-all">{host.id}</code>
        </div>
        {!active ? <fieldset id="host-setup" disabled={busy} className="grid min-w-0 gap-2">
          <label id="host-name-label">Computer name
            <input id="host-name" className={field} maxLength={40} value={settings.name} onChange={e => configure({ name: e.target.value })}/>
          </label>
          <label id="host-origin-label">Companion relay
            <input id="host-origin" className={field} placeholder="https://relay.example.org" value={settings.origin}
              onChange={e => configure({ origin: e.target.value })}/>
          </label>
          <label id="host-credential-label">Enrollment credential (optional)
            <input id="host-credential" key={settings.origin} type="password" autoComplete="off" ref={enrollment} className={field}
              placeholder={host.enrolled && settings.origin === enabled?.origin ? "Saved on this computer" : "From your relay operator"}/>
          </label>
          <strong id="host-shared-label" className="mt-1 font-medium">Shared projects</strong>
          {settings.projects.map((item, i) => <div id={"host-root-" + i} key={item} className="flex min-w-0 items-center gap-2">
            <span id={"host-root-path-" + i} title={item} tabIndex={0} className="min-w-0 flex-1 truncate focus:whitespace-normal">{item}</span>
            <Button id={"host-unshare-" + i} size="xs" onClick={() => configure({ projects: settings.projects.filter(p => p !== item) })}>Remove</Button>
          </div>)}
          <Button id="host-add-root" size="sm" onClick={() => void addFolder()}>Add project</Button>
          <label id="host-file-access-label">File access
            <select id="host-file-access" className={field} value={settings.files} onChange={e => configure({
              files: e.target.value as WorkspaceHostSettings["files"],
              ...(e.target.value === "none" && { git: { commit: false, merge: false, publish: false } }),
            })}>
              <option id="host-files-none" value="none">No access</option>
              <option id="host-files-read" value="read">Read and review</option>
              <option id="host-files-write" value="write">Allow editing with device grants</option>
            </select>
          </label>
          <label id="host-edit-label"><input id="host-edit" type="checkbox" checked={settings.edit} onChange={e => configure({
            edit: e.target.checked, ...(!e.target.checked && { git: { commit: false, merge: false, publish: false } }),
          })}/> Allow agent edits after approval</label>
          {settings.edit && <p id="host-edit-info" className="text-zinc-400">Git projects use managed worktrees. Other folders are edited directly. Keep private work outside cloud sync.</p>}
          {settings.edit && settings.files !== "none" && (["commit", "merge", "publish", "sync", "discard"] as const).map(key =>
            <label id={"host-opt-" + key} key={key}><input id={"host-opt-field-" + key} type="checkbox" checked={!!settings.git[key]}
              onChange={e => configure({ git: { ...settings.git, [key]: e.target.checked } })}/> {rights[key]}</label>)}
          <label id="host-task-label">Allowed tasks (comma separated)
            <input id="host-tasks" className={field} value={tasks} onChange={e => setTasks(e.target.value)}/>
          </label>
          <label id="host-shell-label"><input id="host-shell" type="checkbox" checked={settings.execution.terminal}
            onChange={e => configure({ execution: { ...settings.execution, terminal: e.target.checked } })}/> Allow full host shell</label>
          {(tasks.trim() || settings.execution.terminal) && <p id="host-shell-warning" className="text-amber-400">Shells and tasks run as your host user and can access files outside these folders.</p>}
          <p id="host-start-info" className="text-zinc-400">Requires Node.js 24. Hosting continues when you close the window. Changing shared folders or access may require pairing again.</p>
          <Button id="host-start" size="sm" variant="primary" disabled={!settings.projects.length || !settings.origin || !settings.name.trim()}
            onClick={() => void invokeHost({ action: "start", enrollment: enrollment.current?.value.trim(),
              settings: { ...settings, origin: settings.origin.trim().replace(/\/$/, ""), execution: {
                ...settings.execution, tasks: tasks.split(",").map(x => x.trim()).filter(Boolean),
              } } })}>Start hosting</Button>
        </fieldset> : <>
          <p id="host-active-info" role="status">{enabled?.name} · {enabled?.origin} · {host.status}</p>
          <Button id="host-stop" size="sm" disabled={busy} onClick={() => setConfirm("stop")}>Stop hosting</Button>
          {host.ready && enabled && <>
            <label id="host-scope-label">Pair a device with
              <select id="host-scope" className={field} disabled={busy || host.invitationPending} value={scope} onChange={e => { setScope(e.target.value); setAllow([]); setOffer(""); }}>
                <option id="host-scope-empty" value="">Select a project or workspace</option>
                {enabled.projects.map((root, i) => <option id={"host-project-" + i} key={root} value={"p:" + root}>Project · {root}</option>)}
                {host.workspaces.map((space, i) => <option id={"host-space-" + i} key={space.id} value={space.id}>{space.name} · {space.project}</option>)}
              </select>
            </label>
            {selected && !host.invitationPending && <fieldset id="host-grants" disabled={busy} className="grid min-w-0 gap-2">
              <legend id="host-grants-title" className="mb-2">Device access · view workspaces by default</legend>
              {(Object.keys(rights) as Right[]).filter(key => permits(enabled, key)).map(key =>
                <label id={"host-grant-" + key} key={key}><input id={"host-right-" + key} type="checkbox"
                  disabled={key === "approve" && !allow.includes("agents")} checked={allow.includes(key)}
                  onChange={e => {
                    setOffer("");
                    setAllow(e.target.checked ? [...allow, key] : allow.filter(k => k !== key && !(key === "agents" && k === "approve")));
                  }}/> {rights[key]}</label>)}
              {allow.some(k => k === "terminal" || k === "tasks" || k === "language") && <p id="host-device-risk" className="text-amber-400">This device can run code as your host user.</p>}
              <Button id="host-issue" size="sm" variant="primary" onClick={() => void invokeHost({
                action: "invite", projects: project ? [project] : [], workspaces: project ? [] : [scope], allow,
              })}>Create one-time invitation</Button>
            </fieldset>}
            {offer && <div id="host-offer" className="grid min-w-0 gap-2">
              <p id="host-offer-info">Scan or paste on a trusted device within five minutes. A new invitation replaces the previous one.</p>
              {path && <svg id="host-qr" role="img" aria-label="Workspace invitation" className="mx-auto w-full max-w-64 bg-white"
                viewBox={"0 0 " + qrSize(link) + " " + qrSize(link)} shapeRendering="crispEdges"><path id="host-qr-data" fill="black" d={path}/></svg>}
              <input id="host-token" readOnly aria-label="One-time token" className={field} value={offer} onFocus={e => e.target.select()}/>
              <Button id="host-copy" size="sm" onClick={() => void copy(offer)}>{copied ? "Copied" : "Copy token"}</Button>
            </div>}
          </>}
          {host.invitationPending && <Button id="host-cancel-invite" size="sm" disabled={busy}
            onClick={() => void invokeHost({ action: "cancelInvitation" })}>Cancel pending invitation</Button>}
          <strong id="host-devices-title" className="font-medium">Authorized devices</strong>
          {!host.devices.length && <p id="host-empty" className="text-zinc-400">No devices paired yet.</p>}
          {host.devices.map(device => <div id={"host-device-" + device.id} key={device.id} className="grid min-w-0 gap-1">
            <span id={"host-device-label-" + device.id}>{device.name} · {device.id} · {device.online ? "Online" : "Offline"}</span>
            <span id={"host-device-rights-" + device.id} className="text-zinc-400">{device.authorized ? device.access : "Pair again to restore access"}</span>
            <Button id={"host-device-revoke-" + device.id} size="xs" disabled={busy} onClick={() => setConfirm(device.id)}>Revoke access</Button>
          </div>)}
          {confirm && <div id="host-confirm" role="alert" className="grid gap-2">
            {confirm === "stop" ? "Stop hosting and end remote terminals and tasks?" : "Revoke access for " + confirm + "?"}
            <Button id="host-confirm-action" size="sm" variant="destructive" disabled={busy}
              onClick={() => void invokeHost(confirm === "stop" ? { action: "stop" } : { action: "revoke", device: confirm })}>Confirm</Button>
            <Button id="host-confirm-cancel" size="sm" onClick={() => setConfirm("")}>Cancel</Button>
          </div>}
        </>}
        {(active || host.login) && <label id="host-login-label"><input id="host-login" type="checkbox" disabled={busy} checked={host.login}
          onChange={e => void invokeHost({ action: "login", enabled: e.target.checked })}/> Start hosting at login</label>}
      </>}
    </section>}
  </details>;
}
