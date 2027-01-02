import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from "react";
import { useMobileViewport } from "../hooks/useMobileViewport";
import { Archive, ArrowLeft, FolderPlus, LogOut, Plus, Monitor, RefreshCw, Square, Trash2, X } from "lucide-react";
import { Combobox } from "./Combobox";
import { ChatOptions, availableChoice } from "./ChatOptions";
import { visibleQueue } from "./QueueDrawer";
import { CatalogList, DesktopField, useListing } from "./CatalogList";
import { blank, keyOf, projectList, type Desktop, type Entry } from "../lib/list-filters";
import { BottomNavigation, tabs } from "./BottomNavigation";
import { SettingsView } from "./SettingsView";
import { UpdateBanner } from "./CompanionUpdates";
import { useConfirm } from "./ConfirmDialog";
import { ChatComposer, Timeline } from "./ConversationView";
import { needsAttention, unreadCompletion, type Catalog, type Chat, type Inference, type Request } from "../lib/catalog";
import { daemonVersionWarning } from "../lib/daemon";
import { version } from "../release.json";
import type { Feed, MobileClient } from "../lib/feed";
import { allComputers } from "../lib/computer-list";
import { watchAppBadge } from "../lib/push";

type Project = Catalog["projects"][number];
type Props = {
  client: MobileClient;
  feed: Feed;
  error: string;
  disconnect: (desktopId: string) => Promise<void>;
  forget?: (desktopId: string) => void | Promise<void>;
  reconnect?: (desktopId: string) => void | Promise<void>;
  leave?: () => void | Promise<void>;
  picker?: DesktopPicker;
  onAddDesktop?: () => void;
  openChat?: string;
  openTab?: number;
  onOpenChat?: () => void;
  /** The workspaces of the selected computer. Without them there is no such tab. */
  files?: ReactNode;
};
function resolveLocation(selectedProject: Project | undefined, location: string, branch: string) {
  const repo = selectedProject?.repos?.find(r => location === "new:" + r.id);
  const checkout = selectedProject?.worktrees?.find(w => w.id === location);
  const locationError = !location || checkout ? "" : !repo ? "Choose an available worktree"
    : !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,99}$/.test(branch) || branch.includes("..") ||
      branch.includes("//") || branch.endsWith("/") ? "Enter a valid new branch name" : "";
  return { repo, checkout, locationError };
}

type Selection = { location: string; branch: string };
function locationFields(selectedProject: Project | undefined, location: string, branch: string,
  updateLocation: (change: Partial<Selection>) => void, blocked: boolean, fresh: boolean) {
  if (!selectedProject?.repos?.length) return null;
  const { repo, checkout, locationError } = resolveLocation(selectedProject, location, branch);
  return <>
    <div className="setupField">
      Worktree
      <Combobox label="Worktree" disabled={blocked} value={location}
        onChange={location=>updateLocation({location})} options={[
          {value:"",label:"Project directory"},
          ...(location && !checkout && !repo ? [{value:location,label:"Unavailable",disabled:true}] : []),
          ...(selectedProject?.worktrees ?? []).map(w=>({value:w.id,label:w.name,group:"Existing"})),
          ...(selectedProject?.repos ?? []).map(r=>({value:"new:"+r.id,group:"Create",
            label:"New worktree"+(r.name==="."?"":" in "+r.name)})),
        ]}/>
    </div>
    {repo && <>
      <label>Branch
        <input disabled={!!blocked} autoCapitalize="none" autoCorrect="off" maxLength={100}
          placeholder="feature/search" value={branch} onChange={e => updateLocation({ branch: e.target.value })}/>
      </label>
      <small>Creates {locationError ? "a worktree" : "worktree-" + branch.replaceAll("/", "-")} on the host from HEAD{fresh ? " when you send" : ""}.</small>
    </>}
  </>;
}

function SwitchWorktree({ project, chat, blocked, submit }: {
  project: Project; chat: Chat; blocked: boolean; submit: (request: Request) => void;
}) {
  const current = chat.worktree ? project.worktrees?.find(w => w.name === chat.worktree)?.id ?? "missing" : "";
  const [selection, change] = useState<Selection>({ location: current, branch: "" });
  const { location, branch } = selection;
  const { repo, checkout, locationError } = resolveLocation(project, location, branch);
  return <details className="chatSetup switchTree">
    <summary>Worktree · {chat.worktree || "Project directory"}</summary>
    {locationFields(project, location, branch, patch => change(old => ({ ...old, ...patch })), blocked, false)}
    <button className="primary" disabled={blocked || !!locationError || current === location}
      onClick={event => {
        event.currentTarget.closest("details")!.open = false;
        submit({ kind: "worktree", id: chat.id, segment: chat.segment, project: project.id,
          worktree: repo ? { repo: repo.id, branch } : checkout ? { id: checkout.id } : null });
      }}>
      {repo ? "Create and switch" : "Switch worktree"}
    </button>
  </details>;
}

type Row = Feed["threads"][number] & { storageDevice?: string };
type Target = { desktop: Desktop; project: string; agent: string };
// `base` is the desktop draft this text was edited from, or "" when it was written on the phone.
type LocalDraft = { text: string; base: string };
type Pending = {
  id: string;
  request: Request;
  archive?: { tab: number; title: string; device: string };
  error?: string;
  draft?: string;
  /** Desktop draft this message was sent from, until the desktop reports that it changed. */
  source?: string;
  action?: string;
  creating?: boolean;
};
function legacy(row: Row): Catalog {
  return {
    version: 2,
    seen: 0,
    access: { create: false, send: row.remote !== false, decide: false },
    results: {},
    projects: [{ id: row.thread, name: "Shared chat", agents: [] }],
    chats: [
      {
        id: row.thread,
        agent: row.surface,
        title: row.title,
        messages: row.messages,
        project: row.thread,
        updated: 0,
        actions: [],
        status: "idle",
      },
    ],
  };
}
export function desktops(feed: Pick<Feed,"threads">) {
  const latest = new Map<string, Row>();
  for (const row of feed.threads)
    if (row.catalog?.version === 2 && row.catalog.seen >= (latest.get(row.device)?.catalog?.seen ?? 0))
      latest.set(row.device, row);
  return feed.threads
    .filter((r) => r.catalog ? latest.get(r.device) === r : r.surface === "Agent Chat")
    .map((r) => {
      if (!r.catalog) return { ...r, data: legacy(r) };
      // Older desktops can include non-project conversations in the same snapshot.
      const ids = new Set(r.catalog.projects.map((p) => p.id));
      const chats = r.catalog.chats.filter((chat) => chat.project && ids.has(chat.project));
      const data = { ...r.catalog, chats };
      return { ...r, catalog: data, data };
    });
}
function canCreate(d: Desktop) {
  return d.data.access.create && d.data.access.send;
}
export type DesktopPicker = {
  owner: string;
  current: string;
  items: { id: string; name: string; status: string }[];
  choose: (id: string, tab: number) => void;
  sources?: ReadonlyMap<string, { feed: Feed }>;
};
type DesktopRowItem = { id: string; name: string; status: string };
function liveDesktop(status: string) {
  return status !== "Connect" && status !== "Disconnected";
}
function ConnectionNotice({ problems, onLeave }: {
  problems: DesktopRowItem[];
  onLeave?: () => void;
}) {
  const [dismissed, dismiss] = useState(false);
  if (dismissed) return null;
  function close() {
    dismiss(true);
    document.getElementById("companion-tab-3")?.focus({ preventScroll: true });
  }
  return (
    <dialog open className="connectionNotice" aria-label="Desktop connection problem"
      onKeyDown={event => { if (event.key === "Escape") close(); }}>
      <div>
        <div role="alert">
          {problems.map(({ id, name, status }) => (
            <div key={id}>{name && <strong>{name} · </strong>}{status}</div>
          ))}
        </div>
        {onLeave && <button onClick={onLeave}>My computers</button>}
      </div>
      <button aria-label="Dismiss connection notice" title="Dismiss" onClick={close}>
        <X size={18} />
      </button>
    </dialog>
  );
}
export function DesktopModels({ feed }: { feed: Feed }) {
  const { refreshModels } = feed;
  const desktop = feed.threads[0];
  const providers = desktop?.catalog?.providers;
  if (!refreshModels || !providers?.length) return null;
  return (
    <div id="companion-desktop-models" className="wrap-anywhere">
      <h2>Models on {desktop.device}</h2>
      {providers.map(({ id, label, models, loading, modelError }) => (
        <div key={id} className="flex items-center gap-3 py-1">
          <div className="min-w-0 flex-1">
            {label}
            <small role="status" className="text-[var(--muted)]">
              {loading ? "Refreshing…" : models.length + (models.length === 1 ? " model" : " models")}
            </small>
            {modelError && <small role="alert">{modelError}</small>}
          </div>
          <button id={"companion-refresh-models-" + id} className="min-h-11 shrink-0 px-2"
            aria-label={"Refresh models for " + label} disabled={!feed.online || loading}
            onClick={() => void refreshModels(id, true)}>
            <RefreshCw size={16} /> Refresh
          </button>
        </div>
      ))}
    </div>
  );
}

export function DesktopRows({
  rows, showAll, allStatus, onForget, onDisconnect,
}: {
  rows: DesktopRowItem[];
  showAll: boolean;
  allStatus: string;
  onForget: (item: DesktopRowItem | null) => void;
  onDisconnect: (item: DesktopRowItem | null) => void;
}) {
  const anyLive = rows.some(row => liveDesktop(row.status));
  return (
    <div id="companion-desktops" role="group" aria-label="Desktops">
      {showAll && (
        <div id="companion-desktop-all" className="desktopRow">
          <div id="companion-desktop-all-row" className="chatRow">
            <Monitor size={18}/><span>All desktops<small>{allStatus}</small></span>
          </div>
          <div id="companion-desktop-all-actions" className="desktopActions">
            <button
              id="companion-forget-all"
              className="danger"
              aria-label="Forget all desktops"
              title="Forget all"
              aria-haspopup="dialog"
              onClick={() => onForget(null)}
            >
              <Trash2 size={18}/>
            </button>
            <button
              id="companion-disconnect-all"
              className="danger"
              aria-label="Disconnect from all desktops"
              title="Disconnect from all"
              aria-haspopup="dialog"
              disabled={!anyLive}
              onClick={() => onDisconnect(null)}
            >
              <LogOut size={18}/>
            </button>
          </div>
        </div>
      )}
      {rows.map(item => {
        return (
          <div key={item.id} id={"companion-desktop-" + item.id} className="desktopRow">
            <div id={"companion-desktop-row-" + item.id} className="chatRow" title={item.name}>
              <Monitor size={18}/><span>{item.name}<small>{item.status === "Connect" ? "Disconnected" : item.status}</small></span>
            </div>
            <div id={"companion-desktop-actions-" + item.id} className="desktopActions">
              <button
                id={"companion-forget-" + item.id}
                className="danger"
                aria-label={"Forget " + item.name}
                title="Forget desktop"
                aria-haspopup="dialog"
                onClick={() => onForget(item)}
              >
                <Trash2 size={18}/>
              </button>
              <button
                id={"companion-disconnect-" + item.id}
                className="danger"
                aria-label={"Disconnect " + item.name}
                title="Disconnect"
                aria-haspopup="dialog"
                disabled={!liveDesktop(item.status)}
                onClick={() => onDisconnect(item)}
              >
                <LogOut size={18}/>
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function CompanionShell({ client, feed, error, disconnect, forget, reconnect, leave, picker: relay, onAddDesktop, openChat, openTab = 0, onOpenChat, files }: Props) {
  const [currentTab, select] = useState(0);
  const tab = openChat !== undefined ? openTab : currentTab === 4 && !files ? 0 : currentTab;
  // Keep combined chat IDs in memory, never in a different computer's saved view.
  const combined = relay?.owner === allComputers;
  const viewKey = combined ? "" : "companion.views." + feed.me;
  const [savedViews, setViews] = useState<Record<number, string>>(() => {
    try {
      const saved = viewKey ? JSON.parse(localStorage.getItem(viewKey) ?? "{}") : {};
      // Only Projects and Needs Attention can restore a conversation.
      return { 0: saved[0] ?? "", 1: saved[1] ?? "" };
    } catch { return { 0: "", 1: "" }; }
  });
  useEffect(() => {
    if (feed.me && viewKey) try { localStorage.setItem(viewKey, JSON.stringify(savedViews)); } catch { /* Session only. */ }
  }, [feed.me, viewKey, savedViews]);
  const [device, filterDevice] = useState("");
  const projectView = useListing(feed.me,false);
  const attentionView = useListing(feed.me,true);
  const returnFocus = useRef<Record<number,HTMLElement>>({});
  const [now,tick] = useState(()=>Date.now());
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),60000);
    return ()=>clearInterval(timer);
  },[]);
  const { shell } = useMobileViewport();
  const confirm = useConfirm();
  const [historyError, warn] = useState("");
  const [drafts, write] = useState<Record<string, LocalDraft>>({});
  const [selections, setSelections] = useState<Record<string, {
    provider: string; inference?: Inference; segment?: string;
  }>>({});
  function resetSelection(key: string) {
    setSelections(old => {
      const next = {...old};
      delete next[key];
      return next;
    });
  }
  const [pending, track] = useState<Record<string, Pending>>({});
  const newProjectDialogRef = useRef<HTMLDialogElement>(null);
  const newProjectInputRef = useRef<HTMLInputElement>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectDevice, setNewProjectDevice] = useState("");
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectPending, setNewProjectPending] = useState<{
    device: string;
    thread: string;
    id: string;
    error?: string;
  } | null>(null);
  const [choices, configure] = useState<Record<number, { picker: string; agent: string; serial: string; location?: string; branch?: string }>>(
    {},
  );
  const { picker, agent, serial } = choices[tab] ?? {};
  const { location = "", branch = "" } = choices[tab] ?? {};
  function updateLocation(change: { location?: string; branch?: string }) {
    configure(old => ({ ...old, [tab]: { ...old[tab], ...change } }));
  }
  function pick(value: string) {
    configure((old) => ({ ...old, [tab]: { ...old[tab], picker: value, agent: "", location: "", branch: "" } }));
  }
  function choose(value: string) {
    configure((old) => ({ ...old, [tab]: { ...old[tab], agent: value } }));
  }
  const locks = useRef(new Set<string>());
  // Relay storage is already scoped by owner. Keep existing views
  // stable when the desktop's display name changes.
  const hosted = !!relay;
  const all = useMemo(()=>desktops({threads:feed.threads}).map(d =>
    hosted ? { ...d, storageDevice: "Desktop" } : d),[feed.threads,hosted]);
  const hosts = useMemo(() => [...new Set([...feed.peers.map(p => p.device), ...all.map(d => d.device)])],
    [feed.peers, all]);
  const liveHosts = new Set(all.map(d => d.device));
  const items = relay?.items ?? hosts.map(id => ({
    id, name: id,
    status: !feed.online ? "Offline" : liveHosts.has(id) ? "Connected" : "Disconnected",
  }));
  const chosen = combined ? "" : relay?.current ?? (device || (hosts.length === 1 ? hosts[0] : ""));
  const multiple = !chosen && items.length > 1;
  const liveCount = items.filter(item => item.status === "Connected").length;
  const desktopItems = items.length > 1
    ? [{ id: "", name: "All Computers", status: liveCount + " connected" }, ...items] : items;
  useEffect(() => {
    if (relay) return;
    if (device && !hosts.includes(device)) filterDevice("");
    setViews((old) => {
      let changed = false;
      const next = { ...old };
      for (const n of [0, 1]) {
        const key = old[n];
        if (!key || key === "new") continue;
        try {
          const [id] = JSON.parse(key) as [string];
          if (!hosts.includes(id)) {
            next[n] = "";
            changed = true;
          }
        } catch { /* Keep an unreadable view key. */ }
      }
      return changed ? next : old;
    });
  }, [relay, device, hosts]);
  const access = multiple || !feed.online ? undefined : all.find(d=>relay || d.device===chosen)?.catalog?.access;
  const projectModel = useMemo(()=>
    projectList(all,device,projectView.filters,projectView.view.sort,false,now),
    [all,device,projectView.filters,projectView.view.sort,now]);
  const attentionModel = useMemo(()=>
    projectList(all,device,attentionView.filters,attentionView.view.sort,true,now),
    [all,device,attentionView.filters,attentionView.view.sort,now]);
  const { entries, projects, visibleProjects } = projectModel;
  // Resolve before rendering or requesting history. A stale saved view must
  // never mark an unrelated conversation as read while the catalog catches up.
  const noticeKey = openChat && entries.find(e => e.chat.id === openChat || e.chat.segment === openChat)?.key;
  const views = useMemo(() => openChat === undefined ? savedViews : { ...savedViews, [openTab]: noticeKey ?? "" },
    [openChat, savedViews, openTab, noticeKey]);
  useEffect(() => {
    if (openChat === undefined) return;
    select(openTab);
    const key = noticeKey ?? "";
    setViews(old => old[openTab] === key ? old : { ...old, [openTab]: key });
    if (!openChat) {
      document.querySelector<HTMLElement>(`#companion-list-${openTab} .desktopField .pick`)?.focus({ preventScroll: true });
    }
    if (!openChat || noticeKey) onOpenChat?.();
  }, [openChat, openTab, noticeKey, onOpenChat]);
  const attention = entries.filter((e) => e.chat.project && needsAttention(e.chat));
  const badge = relay && relay.owner === relay.current && feed.online ? attention.length : undefined;
  useEffect(() => {
    // Every fresh snapshot supersedes a push, even if both snapshots had zero items.
    if (badge !== undefined) return watchAppBadge(badge);
  }, [badge, feed.threads]);
  const targets: Target[] = projects.filter(({desktop, project}) => canCreate(desktop) && project.agents.length)
          .map(({ desktop, project }) => ({ desktop, project: project.id, agent: project.agents[0] }));
  const projectCreateDesktops = all.filter(
    (d) => feed.online && (!device || d.device === device) && canCreate(d) && d.data.canCreateProject,
  );
  const selectedNewProjectDesktop =
    projectCreateDesktops.find((d) => d.device === newProjectDevice) ?? projectCreateDesktops[0];
  const pendingProjectDesktop = newProjectPending
    ? all.find((d) => d.device === newProjectPending.device && d.thread === newProjectPending.thread)
    : undefined;
  const pendingProjectResult =
    newProjectPending?.id && pendingProjectDesktop
      ? pendingProjectDesktop.data.results[newProjectPending.id]
      : undefined;
  const pendingProjectStatus = newProjectPending?.id
    ? feed.commands.find((c) => c.id === newProjectPending.id)?.status
    : undefined;
  const pendingProjectError =
    newProjectPending?.error ||
    (pendingProjectResult?.startsWith("error:")
      ? pendingProjectResult.slice(6)
      : pendingProjectStatus === "rejected"
        ? "Could not create project. Check desktop settings and permissions."
        : pendingProjectStatus === "uncertain"
          ? "Delivery uncertain. Check your desktop before retrying."
          : "");
  const creatingProject =
    !!newProjectPending &&
    !pendingProjectError &&
    (!pendingProjectResult || pendingProjectResult.startsWith("error:"));

  useEffect(() => {
    const dialog = newProjectDialogRef.current;
    if (!dialog) return;
    if (newProjectOpen) {
      if (!dialog.open) dialog.showModal();
      requestAnimationFrame(() => newProjectInputRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [newProjectOpen]);

  useEffect(() => {
    if (!newProjectOpen || !newProjectPending || !pendingProjectDesktop) return;
    if (!pendingProjectResult || pendingProjectResult.startsWith("error:")) return;
    const ready = targets.find(
      (t) => t.desktop.device === pendingProjectDesktop.device && t.project === pendingProjectResult,
    );
    if (!ready) return;
    setNewProjectOpen(false);
    setNewProjectPending(null);
    setNewProjectName("");
    create(keyOf(ready.desktop, ready.project));
  }, [newProjectOpen, newProjectPending, pendingProjectDesktop, pendingProjectResult, targets]);

  function openNewProject() {
    setNewProjectDevice(projectCreateDesktops[0]?.device ?? "");
    setNewProjectName("");
    setNewProjectPending(null);
    setNewProjectOpen(true);
  }

  function closeNewProject() {
    if (creatingProject) return;
    setNewProjectOpen(false);
    setNewProjectPending(null);
  }

  async function submitNewProject() {
    const targetDesktop = selectedNewProjectDesktop;
    const trimmed = newProjectName.trim();
    if (!targetDesktop || !trimmed || creatingProject) return;
    setNewProjectPending({ device: targetDesktop.device, thread: targetDesktop.thread, id: "" });
    try {
      const send = await client.prepare(targetDesktop, { kind: "createProject", name: trimmed });
      await send();
      setNewProjectPending({ device: targetDesktop.device, thread: targetDesktop.thread, id: send.id });
    } catch (e) {
      setNewProjectPending({
        device: targetDesktop.device,
        thread: targetDesktop.thread,
        id: "",
        error: String(e),
      });
    }
  }
  const target = targets.find((t) => keyOf(t.desktop, t.project) === picker);
  const selectedProject = projects.find((p) => p.desktop === target?.desktop && p.project.id === target.project)
    ?.project;
  const options = selectedProject?.agents;
  const { repo, checkout, locationError } = resolveLocation(selectedProject, location, branch);
  const activeAgent =
    agent && !options?.includes(agent) ? "" : agent || target?.agent || "";
  function go(n: number, key = "") {
    if (openChat !== undefined) onOpenChat?.();
    if (key && document.activeElement instanceof HTMLElement) returnFocus.current[n]=document.activeElement;
    setViews((old) => ({ ...old, [n]: key }));
    if (!key) requestAnimationFrame(()=>returnFocus.current[n]?.focus({preventScroll:true}));
  }
  function create(project = "") {
    const first = targets.find(t => visibleProjects.has(keyOf(t.desktop, t.project)));
    const dest = project || (first ? keyOf(first.desktop, first.project) : "");
    const initial = targets.find((t) => keyOf(t.desktop, t.project) === dest);
    configure((old) => ({
      ...old,
      [tab]: { picker: dest, agent: initial?.agent ?? "", serial: crypto.randomUUID() },
    }));
    go(tab, "new");
  }
  async function submit(key: string, d: Desktop, request: Request) {
    if (locks.current.has(key)) return;
    locks.current.add(key);
    const next: Pending = {
      id: "",
      request,
      archive: request.kind === "archive" ? {
        tab, device: d.device, title: d.data.chats.find(c => c.id === request.id)?.title || "Untitled conversation",
      } : undefined,
      creating: request.kind === "create",
      action: request.kind === "decide" ? request.action : undefined,
      draft: request.kind === "send" || request.kind === "switchProvider" || request.kind === "create" ? request.text : undefined,
      source: request.kind === "send" || request.kind === "switchProvider" ? request.draft : undefined,
    };
    track((old) => ({ ...old, [key]: next }));
    try {
      const send = await client.prepare(d, d.catalog ? request : request.kind === "send" ? request.text : "");
      await send();
      const id = send.id;
      track((old) => ({ ...old, [key]: { ...next, id } }));
    } catch (e) {
      track((old) => ({ ...old, [key]: { ...next, error: String(e) } }));
    } finally {
      locks.current.delete(key);
    }
  }
  // Advance only the draft that produced this receipt. Changing tabs must never redirect a later selection.
  if (views[tab] === "new" && target) {
    const draftKey = keyOf(target.desktop, ["new", serial, target.project, activeAgent].join("/"));
    const receipt = pending[draftKey];
    const result = receipt?.creating && target.desktop.data.results[receipt.id];
    const opened = result && entries.find((e) => e.desktop === target.desktop && e.chat.id === result);
    if (opened) {
      go(tab, opened.key);
    }
  }
  function clearReceipt(key: string, receipt: Pending) {
    track(old => {
      if (old[key] !== receipt) return old;
      const next = { ...old };
      delete next[key];
      return next;
    });
  }
  useEffect(() => {
    for (const [key, receipt] of Object.entries(pending)) {
      if (!receipt.archive || !receipt.id) continue;
      if (!feed.commands.some(c => c.id === receipt.id && c.status === "submitted")) continue;
      clearReceipt(key, receipt);
      for (const n of [0, 1]) {
        if (views[n] !== key) continue;
        setViews(old => old[n] === key ? { ...old, [n]: "" } : old);
        if (n === tab) requestAnimationFrame(() => {
          const list = document.getElementById("companion-list-" + n);
          list?.querySelector<HTMLElement>("header button, input[type=search]")?.focus({ preventScroll: true });
        });
      }
    }
  }, [views, pending, feed.commands, tab]);
  // Release sent text so the next desktop draft can appear in the same input.
  useEffect(() => {
    for (const [key, p] of Object.entries(pending)) {
      if (p.request.kind !== "send" && p.request.kind !== "switchProvider") continue;
      const accepted = p.draft !== undefined && feed.commands.some(c => c.id === p.id && c.status === "submitted");
      const remote = entries.find(e => e.key === key)?.chat.draft;
      const changed = p.source !== undefined && remote !== undefined && remote !== p.source;
      if (!accepted && !changed) continue;
      if (accepted) write(old => {
        if (old[key]?.text !== p.draft) return old;
        const next = { ...old };
        delete next[key];
        return next;
      });
      // A plan is built once. The next message is an ordinary one again.
      if (accepted && p.request.inference?.mode === "build") resetSelection(key);
      track(old => old[key] !== p ? old : { ...old, [key]: {
        ...p, ...(accepted && { draft: undefined }), ...(changed && { source: undefined }),
      } });
    }
  }, [pending, feed.commands, entries]);
  const selected = entries.find((e) => e.key === views[tab]);
  const readDevice = selected?.desktop.device,
    thread = selected?.desktop.thread,
    id = selected?.chat.id;
  const modern = !!selected?.desktop.catalog;
  const unread = selected && unreadCompletion(selected.chat) ? selected.chat.updated : undefined;
  // A new aggregate snapshot changes the router, not the chat being watched.
  const prepareRead = useEffectEvent((device: string, thread: string, id: string) =>
    client.prepare({ device, thread }, { kind: "read", id, limit: 60 }));
  useEffect(() => {
    if (!modern || !id || !readDevice || !thread) return;
    let closed = false;
    const read = () => {
      if (document.hidden) return;
      void prepareRead(readDevice, thread, id)
        .then(async (send) => {
          if (!closed) {
            await send();
            if (!closed) warn("");
          }
        })
        .catch(() => {
          if (!closed) warn("History request failed. Reopen to retry.");
        });
    };
    read();
    document.addEventListener("visibilitychange", read);
    const timer = setInterval(read, 60000);
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", read);
      clearInterval(timer);
    };
  }, [readDevice, thread, id, modern, unread]);
  function commandState(key: string, d?: Desktop, chat?: Chat) {
    const p = pending[key];
    if (!p) return { blocked: false };
    const result = d?.data.results[p.id];
    const status = feed.commands.find((c) => c.id === p.id)?.status;
    const waiting =
      !p.error && !result && !["submitted", "rejected", "uncertain"].includes(status ?? "");
    const blocked =
      waiting ||
      (p.creating && status === "submitted" && !result) ||
      status === "uncertain" ||
      !!(p.action && chat?.actions.some((a) => a.id === p.action) && status === "submitted");
    return { status, result, blocked };
  }
  function archiveAction({ key, desktop: d, chat }: Entry) {
    if (!feed.online || !d.catalog || !d.data.access.archive || chat.status === "running" ||
        chat.actions.length || chat.queue?.length || commandState(key, d, chat).blocked) return;
    return () => {
      void confirm({
        title: "Archive “" + chat.title + "”?",
        description: "This closes the chat on " + d.device + ". You can reopen it from desktop history.",
        confirmLabel: "Archive chat",
        danger: true,
      }).then((ok) => {
        if (ok) void submit(key, d, { kind: "archive", id: chat.id, segment: chat.segment ?? chat.id });
      });
    };
  }
  // Keep feedback outside the scrolling list, even if a status change filtered out the row.
  function archiveNotice(n: number) {
    for (const [key, p] of Object.entries(pending)) {
      if (!p.archive || (views[n] ? views[n] !== key : p.archive.tab !== n)) continue;
      const { title, device: host } = p.archive;
      if (device && device !== host) continue;
      const { result, status } = commandState(key, all.find(d => d.device === host));
      if (status === "submitted") continue;
      const message = p.error ||
        (result?.startsWith("error:") ? result.slice(6)
          : status === "uncertain" ? "Delivery uncertain. Check desktop history before archiving again."
          : status === "rejected" ? "Could not archive chat. Refresh and try again." : "");
      return (
        <div className="archiveNotice" role={message ? "alert" : "status"}>
          <span>{message ? `“${title}”: ${message}` : `Archiving “${title}”…`}</span>
          {message && <button onClick={() => clearReceipt(key, p)}>
            {status === "uncertain" ? "I checked history" : "Dismiss"}
          </button>}
        </div>
      );
    }
  }
  function conversation(n: number) {
    const fresh = views[n] === "new";
    const entry = entries.find((e) => e.key === views[n]);
    const dest = fresh && n === tab ? target : undefined;
    const d = entry?.desktop ?? dest?.desktop;
    const key =
      entry?.key ?? (dest ? keyOf(dest.desktop, ["new", serial, dest.project, activeAgent].join("/")) : "");
    const p = pending[key];
    const { result, status, blocked } = commandState(key, d, entry?.chat);
    const created =
      p?.creating && result && !result.startsWith("error:")
        ? entries.find((e) => e.desktop === d && e.chat.id === result)
        : undefined;
    const chat = entry?.chat ?? created?.chat;
    const owner = d?.data.projects.find(project => project.id === chat?.project);
    const archive = entry && archiveAction(entry);
    // The desktop clears a sent draft before its next snapshot arrives here.
    const consumed = status === "submitted" && p?.source !== undefined && p.source === chat?.draft;
    const remote = consumed ? "" : chat?.draft ?? "";
    const saved = drafts[key];
    // Clearing the input hides that desktop draft only until the desktop changes it.
    const local = saved && (saved.text || chat?.draft === undefined || saved.base === remote) ? saved : undefined;
    const draft = local?.text ?? remote;
    const base = local ? local.base : remote;
    const submitted =
      p?.draft === draft &&
      !!p.draft &&
      !result?.startsWith("error:") &&
      (status === "submitted" || !!created);
    const offline = !feed.online || !d;
    const selection = selections[key];
    const providerId = selection?.provider ?? chat?.agent ?? activeAgent;
    const inference = selection?.inference;
    const switching = !!chat && providerId !== chat.agent;
    const canSwitch = !!(chat?.segment && d && canCreate(d) && !chat.actions.length && d.data.providers);
    // Once the desktop echoes an accepted change, follow its settings again.
    if (selection && chat && p && (p.request.kind === "send" || p.request.kind === "switchProvider") &&
        p.request.inference === inference && providerId === chat.agent &&
        (selection.segment !== chat.segment || (inference && chat.inference?.model === inference.model &&
          chat.inference.thinking === inference.thinking))) resetSelection(key);
    const unavailable = selection && d && (selection.segment !== chat?.segment ||
      (switching && (!canSwitch || !owner?.agents.includes(providerId))) ||
      (inference && !availableChoice(d.data, providerId, inference)));
    const busyChat = chat?.status === "running" || !!chat?.queue?.length;
    const queueing = busyChat && !!d?.data.canQueue && !switching;
    const versionWarning = daemonVersionWarning(d?.data.daemonVersion, version);
    const disabled = offline ? "Desktop offline. Reconnect to send." : blocked
      ? "Waiting for delivery"
      : unavailable
        ? "This choice is no longer available. Choose a model or reset to desktop settings."
      : !d?.data.access.send
        ? "Sending is disabled on desktop"
        : fresh && !d.data.access.create
          ? "Creation is disabled on desktop"
          : fresh && !activeAgent
            ? "No available agent"
            : fresh && locationError ? locationError
            : busyChat && !queueing
              ? "Waiting for the current response"
              : queueing && (chat?.queue?.length ?? 0) >= 20
                ? "Queue full. Wait for a message to finish or cancel one."
                : "";
    const otherDraft = !blocked && !submitted && !!remote.trim() && remote !== draft && (!draft || base !== remote);
    const source = base.trim() ? { draft: base } : {};
    const request = (text: string): Request =>
      dest
        ? { kind: "create", project: dest.project, agent: activeAgent, text, ...(inference && {inference}),
            ...(repo ? { worktree: { repo: repo.id, branch } } : checkout ? { worktree: { id: checkout.id } } : {}) }
        : switching
          ? { kind:"switchProvider", id:chat!.id, segment:chat!.segment!, agent:providerId, text, inference, ...source }
          : { kind: "send", id: chat!.id, segment:chat!.segment, text, ...(queueing && {queue:true}), ...(inference && {inference}), ...source };
    return (
      <div className="conversation" hidden={!views[n]}>
        <header>
            <button aria-label="Back" onClick={() => go(n)}>
              <ArrowLeft size={20} />
            </button>
          <div className="identity">
            <strong>{chat?.title || "New chat"}</strong>
            <small>
              {[
                d?.device,
                d?.data.projects.find((p) => p.id === chat?.project)?.name,
                chat?.worktree,
                chat?.agent || activeAgent,
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </div>
          {entry && d?.catalog && d.data.access.archive && chat && chat.status !== "running" && (
            <button
              aria-label="Archive chat"
              title={chat.actions.length ? "Resolve pending requests before archiving"
                : chat.queue?.length ? "Cancel queued messages before archiving"
                : "Archive chat"}
              disabled={!archive}
              onClick={archive}
            >
              <Archive size={18} />
            </button>
          )}
          {d && chat?.stopTurn && d.data.access.stop && (
            <button
              className="danger"
              aria-label="Stop running chat"
              disabled={!!blocked || !!offline || (p?.request.kind === "stop" && p.request.turn === chat.stopTurn && status === "submitted")}
              onClick={() => {
                if (!chat.stopTurn) return;
                void confirm({
                  title: "Stop the current response?",
                  description: "This stops " + chat.title + " on the desktop.",
                  confirmLabel: "Stop response",
                  danger: true,
                }).then((ok) => {
                  if (ok && chat.stopTurn)
                    void submit(key, d, {kind:"stop", id:chat.id, turn:chat.stopTurn});
                });
              }}
            >
              <Square size={15} fill="currentColor" /> Stop
            </button>
          )}
        </header>
        {!d ? (
          <p>
            {fresh
              ? "Choose a shared project with new chats enabled on the desktop."
              : "Conversation unavailable."}
          </p>
        ) : (
          <>
            {historyError && modern && <p role="alert">{historyError}</p>}
            {fresh && !created && (
              <div className="chatSetup">
                <div className="setupField">
                  Project
                  <Combobox label="Project" value={keyOf(d,dest!.project)} disabled={!!blocked} details
                    options={targets.map(t=>({value:keyOf(t.desktop,t.project),detail:t.desktop.device,
                      label:t.desktop.data.projects.find(p=>p.id===t.project)?.name ?? "Shared project"}))}
                    onChange={pick}/>
                </div>
                {locationFields(selectedProject, location, branch, updateLocation, !!blocked, true)}
              </div>
            )}
            {entry && chat && owner?.worktrees && canCreate(d) &&
              !!owner.repos?.length && (
                <SwitchWorktree key={JSON.stringify([entry.key, chat.segment, chat.worktree])} project={owner} chat={chat}
                  blocked={!!blocked || offline || chat.status === "running" || !!chat.actions.length}
                  submit={request => void submit(key, d, request)} />
              )}
            {entry && chat ? (
              <Timeline
                key={entry.key}
                chat={chat}
                decide={!blocked && !offline && d.data.access.decide}
                send={d.data.access.send}
                submit={(r) => void submit(key, d, r)}
                approvalAsk={d.data.approvalAsk}
                review={p?.request.kind === "askApproval" ? d.data.reviews?.[p.id] : undefined}
                asking={p?.request.kind === "askApproval" && !d.data.reviews?.[p.id] && status !== "rejected"}
                load={(limit) =>
                  void client
                    .prepare(d, { kind: "read", id: chat.id, limit })
                    .then((fn) => fn())
                    .catch(() => warn("Could not load earlier messages. Retry."))
                }
              />
            ) : (
              <div className="timeline">
                {created ? (
                  <button className="primary" onClick={() => go(n, created.key)}>
                    Open {created.chat.title}
                  </button>
                ) : (
                  <p>{checkout ? "Working in " + checkout.name : "Start a conversation on " + d.device + "."}</p>
                )}
              </div>
            )}
            {p && !p.archive && (
              <small role="status">
                {p.error ||
                  (result?.startsWith("error:")
                    ? result.slice(6)
                    : status === "uncertain"
                      ? "Delivery uncertain. Check desktop history before sending again."
                      : status === "rejected"
                        ? "Rejected. Check permissions and refresh the conversation."
                        : status || "Sending…")}
                {status === "uncertain" && <button onClick={() => clearReceipt(key, p)}>I checked history</button>}

              </small>
            )}
            {switching && !unavailable && <small role="status" className="switchNotice">
              Sending switches to {d.data.providers?.find(p=>p.id===providerId)?.label ?? providerId} and shares recent chat text.
              <button onClick={()=>resetSelection(key)} disabled={!!blocked}>Cancel</button>
            </small>}
            {!created && (d.data.access.send || visibleQueue(chat?.queue).length > 0) && (
              <ChatOptions catalog={d.data} agent={providerId} agents={(owner ?? selectedProject)?.agents ?? []}
                refreshModels={n === tab && !offline ? (relay?.sources?.get(d.thread)?.feed ?? feed).refreshModels : undefined}
                value={inference ?? (switching ? undefined : chat?.inference)} existing={!!entry}
                disabled={!!blocked || offline || chat?.status === "running"}
                queue={chat?.queue}
                queueAgent={chat?.agent}
                queueBusy={!!blocked || offline}
                queueAct={d.data.access.send && chat ? (item, action) => {
                  void submit(key, d, { kind: "queue", id: chat.id, segment: chat.segment, item, ...action });
                } : undefined}
                settings={d.data.access.send}
                choose={fresh ? id => {
                  if (!dest) return;
                  const nextKey = keyOf(d, ["new", serial, dest.project, id].join("/"));
                  write(old=>({...old,[nextKey]:{text:draft,base:""}}));
                  choose(id);
                } : canSwitch ? id => {
                  if (id === chat?.agent) resetSelection(key);
                  else setSelections(old=>({...old,[key]:{provider:id,segment:chat?.segment}}));
                } : undefined}
                change={choice=>setSelections(old=>({...old,[key]:{provider:providerId,inference:choice,segment:chat?.segment}}))}/>
            )}
            {unavailable && <button onClick={()=>resetSelection(key)}>Reset to desktop settings</button>}
            {otherDraft && <small role="status" className="switchNotice">
              The desktop has a different draft.
              <button onClick={() => write(old => {
                const next = { ...old };
                delete next[key];
                return next;
              })}>Use desktop draft</button>
            </small>}
            {!!chat?.draftAttachments && !!draft && !submitted && base === remote && <small className="switchNotice">
              Includes {chat.draftAttachments} desktop {chat.draftAttachments === 1 ? "attachment" : "attachments"}
            </small>}
            {!created && versionWarning && <small className="switchNotice" role="status">{versionWarning}</small>}
            {!created && (
              <ChatComposer
                draft={submitted ? "" : draft}
                write={(v) => {
                  // An edit made while a message is in flight belongs to the next one.
                  if (p?.draft !== undefined) track((old) => ({ ...old, [key]: { ...old[key], draft: undefined } }));
                  const shown = submitted ? "" : draft;
                  write((old) => ({ ...old, [key]: { text: v, base: !v ? remote : !shown ? "" : base } }));
                }}
                disabled={disabled}
                queueing={queueing}
                send={() => void submit(key, d, request(draft))}
              />
            )}
          </>
        )}
      </div>
    );
  }
  function openDesktop(id: string) {
    if (relay) {
      if (openChat !== undefined) onOpenChat?.();
      relay.choose(id, tab);
      return;
    }
    for (const item of items) {
      if ((!id || item.id === id) && item.status === "Disconnected") void reconnect?.(item.id);
    }
    filterDevice(id);
    projectView.set(blank);
    attentionView.set(blank);
    setViews({});
  }
  function requestForget(item: DesktopRowItem | null) {
    const allRows = !item;
    void confirm({
      title: allRows ? "Forget all desktops?" : "Forget " + item.name + "?",
      description: allRows
        ? "This removes every desktop from this device. You’ll need to pair again to reconnect. Desktop history stays intact."
        : "This removes the desktop from this device. You’ll need to pair again to reconnect. Desktop history stays intact.",
      confirmLabel: allRows ? "Forget all" : "Forget desktop",
      danger: true,
    }).then((ok) => {
      if (ok) void forget?.(item?.id ?? "");
    });
  }
  function requestDisconnect(item?: DesktopRowItem | null) {
    if (!item) {
      if (!items.length) {
        void confirm({
          title: "Disconnect this device?",
          description: "Local messages, credentials and drafts will be cleared. Desktop history will remain.",
          confirmLabel: "Disconnect",
          danger: true,
        }).then((ok) => {
          if (ok) void (leave ? leave() : disconnect(""));
        });
        return;
      }
      void confirm(
        feed.me.length === 64
          ? {
              title: "Disconnect from all desktops and return to My computers?",
              description: "This ends live sessions. Pairing stays on this device.",
              confirmLabel: "Disconnect",
              danger: true,
            }
          : {
              title: "Disconnect from all desktops?",
              description: "Projects and chats will leave Companion. Desktops stay listed until you forget them.",
              confirmLabel: "Disconnect",
              danger: true,
            },
      ).then((ok) => {
        if (ok) void disconnect("");
      });
      return;
    }
    const remaining = items.filter((other) => other.id !== item.id && liveDesktop(other.status));
    const last = remaining.length === 0;
    void confirm(
      relay || feed.me.length === 64
        ? {
            title: last && (combined || item.id === (relay?.current ?? item.id))
              ? "Disconnect " + item.name + " and return to My computers?"
              : "Disconnect " + item.name + "?",
            description: "This ends the live session. Pairing stays on this device.",
            confirmLabel: "Disconnect",
            danger: true,
          }
        : {
            title: "Disconnect " + item.name + "?",
            description: last
              ? "Projects and chats will leave Companion. The desktop stays listed until you forget it."
              : "Projects and chats from this desktop will leave Companion. Other desktops stay connected.",
            confirmLabel: "Disconnect",
            danger: true,
          },
    ).then((ok) => {
      if (ok) void disconnect(item.id);
    });
  }
  if (relay && relay.owner !== relay.current) return null;
  const problems = relay
    ? relay.items.filter(({ status }) => liveDesktop(status) && status !== "Connected" && status !== "Connecting…")
    : error || !feed.online
      ? [{ id: feed.me, name: "", status: error || "Offline. Reconnecting…" }]
      : [];
  const canLeave = feed.me.length === 64 && problems.some(item => item.id === chosen || !relay);
  return (
    <div id="companion-shell" className="shell" ref={shell}>
      <UpdateBanner />
      {problems.length > 0 && (
        <ConnectionNotice
          key={JSON.stringify(problems)}
          problems={problems}
          onLeave={canLeave ? () => void (leave ? leave() : disconnect("")) : undefined}
        />
      )}
      {tabs.map(({ label, id: n }) => (
        <section key={label} hidden={tab !== n}>
          <div id={`companion-list-${n}`} className="list" hidden={!!views[n]}>
            {n != 2 && (
              <header>
                <h1>{label}{n===1 && <small className="queueCount">{attention.length}</small>}</h1>
                {n === 3 && <button id="add-desktop" onClick={onAddDesktop ?? (() => window.open("/", "_blank", "noopener"))}>
                  <Plus size={18}/> Add desktop
                </button>}
                {n === 0 && (projectCreateDesktops.length > 0 || targets.some(t => visibleProjects.has(keyOf(t.desktop, t.project)))) && (
                  <div className="headerActions">
                    {projectCreateDesktops.length > 0 && (
                      <button
                        id="add-projects-button"
                        className="newProject"
                        aria-label="Add Projects"
                        aria-haspopup="dialog"
                        aria-expanded={newProjectOpen}
                        aria-controls="add-projects-drawer"
                        onClick={openNewProject}
                      >
                        <FolderPlus size={18} /> Add Projects
                      </button>
                    )}
                    {targets.some(t => visibleProjects.has(keyOf(t.desktop, t.project))) && (
                      <button className="startChat" aria-label="New chat" onClick={() => create()}>
                        <Plus size={18} /> New chat
                      </button>
                    )}
                  </div>
                )}
              </header>
            )}
            {n === 3 && <>
              {!!items.length && <DesktopRows
                rows={items}
                showAll={!relay && items.length > 1}
                allStatus={feed.online ? liveCount + " connected" : "Offline"}
                onForget={requestForget}
                onDisconnect={requestDisconnect}
              />}
              <DesktopModels feed={feed} />
              {!items.length && <>
                <p>Open ce-ade on a desktop and enable Companion.</p>
                <button
                  id="companion-disconnect"
                  className="danger secondary disconnectDesktop"
                  onClick={() => requestDisconnect()}
                >
                  <LogOut size={17} /> Disconnect
                </button>
              </>}
            </>}
            {(n === 0 || n === 1) && <CatalogList
              archiveAction={archiveAction}
              listing={n === 0 ? projectView : attentionView} model={n === 0 ? projectModel : attentionModel}
              now={now} create={create} open={key=>go(n,key)}
              empty={!feed.online ? "Offline · Waiting for a connection" :
                !items.length ? "Connect a desktop to get started." :
                device && items.some(item => item.id === device && item.status === "Disconnected") ? "Desktop disconnected. Choose another desktop." :
                !all.length && items.length && items.every(item => item.status === "Disconnected") ? "No connected desktops." :
                !all.length ? "Waiting for shared projects…" :
                !projects.length ? "Share projects from the desktop Companion panel to see them here." :
                n === 1 && !attention.length ? "Nothing needs your attention" : ""}
              desktop={<DesktopField items={desktopItems} value={chosen} choose={openDesktop}
                access={access} multiple={multiple}/>}
            />}
            {n === 2 && (
              <SettingsView me={feed.me} />
            )}
            {n === 4 && files}
          </div>
          {views[n] && conversation(n)}
          {(n === 0 || n === 1) && archiveNotice(n)}
        </section>
      ))}
      <dialog
        id="add-projects-drawer"
        ref={newProjectDialogRef}
        className="projectDrawer"
        aria-labelledby="add-projects-title"
        onCancel={(event) => {
          if (creatingProject) event.preventDefault();
        }}
        onClose={() => {
          if (newProjectOpen) closeNewProject();
          document.getElementById("add-projects-button")?.focus({ preventScroll: true });
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeNewProject();
        }}
      >
        <form
          id="add-projects-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submitNewProject();
          }}
        >
          <header id="add-projects-header">
            <h2 id="add-projects-title">Add project</h2>
            <button
              id="add-projects-close"
              type="button"
              aria-label="Close add project"
              disabled={creatingProject}
              onClick={closeNewProject}
            >
              <X id="add-projects-close-icon" size={16} />
            </button>
          </header>
          <p id="add-projects-description">
            Creates a Git repository with a default .gitignore in your desktop’s default new project folder and starts a chat.
          </p>
          <div className="newProjectField" id="add-projects-desktop">
            Desktop
            <Combobox
              label="Desktop"
              value={selectedNewProjectDesktop?.device ?? ""}
              disabled={creatingProject}
              options={projectCreateDesktops.map((d) => ({
                value: d.device,
                label: items.find((item) => item.id === d.device)?.name ?? d.device,
              }))}
              onChange={setNewProjectDevice}
            />
          </div>
          <label className="newProjectField" htmlFor="add-projects-name">
            Project name
            <input
              id="add-projects-name"
              ref={newProjectInputRef}
              type="text"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={100}
              disabled={creatingProject}
              placeholder="my-project"
              value={newProjectName}
              onChange={(event) => {
                setNewProjectName(event.target.value);
                if (newProjectPending && !creatingProject) setNewProjectPending(null);
              }}
            />
          </label>
          {pendingProjectError && (
            <p id="add-projects-error" role="alert" className="newProjectError">
              {pendingProjectError}
            </p>
          )}
          <div className="addProjectActions" id="add-projects-actions">
            <button id="add-projects-cancel" type="button" disabled={creatingProject} onClick={closeNewProject}>
              Cancel
            </button>
            <button
              id="add-projects-submit"
              type="submit"
              className="primary"
              disabled={creatingProject || !newProjectName.trim() || !selectedNewProjectDesktop}
            >
              {creatingProject ? "Creating…" : "Create project"}
            </button>
          </div>
        </form>
      </dialog>
      <BottomNavigation
        tab={tab}
        files={!!files}
        connectionProblem={problems.length > 0}
        count={attention.length}
        onTab={(n) => {
          if (openChat !== undefined) onOpenChat?.();
          if (n === tab) {
            if (views[n]) go(n);
            else document.getElementById(`companion-list-${n}`)?.scrollTo({ top: 0 });
          }
          select(n);
        }}
      />
    </div>
  );
}
