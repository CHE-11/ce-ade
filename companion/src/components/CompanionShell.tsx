import { useEffect, useMemo, useRef, useState } from "react";
import { useMobileViewport } from "../hooks/useMobileViewport";
import { Archive, ArrowLeft, ChevronRight, Plus, Check, Monitor, Square, Trash2 } from "lucide-react";
import { Combobox } from "./Combobox";
import { ChatOptions, availableChoice } from "./ChatOptions";
import { visibleQueue } from "./QueueDrawer";
import { CatalogList, DesktopField, useListing } from "./CatalogList";
import { blank, keyOf, projectList, type Desktop, type Entry } from "../lib/list-filters";
import type { MobileProps } from "./Hosted";
import { BottomNavigation, tabs } from "./BottomNavigation";
import { SettingsView } from "./SettingsView";
import { useConfirm } from "./ConfirmDialog";
import { ChatComposer, Timeline } from "./ConversationView";
import { needsAttention, type Catalog, type Chat, type Inference, type Request } from "../lib/catalog";
import type { Feed } from "../lib/hosted";

type Project = Catalog["projects"][number];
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
  choose: (id: string) => void;
  requestForget: (id: string) => void;
};

export function CompanionShell({ client, feed, error, disconnect, picker: relay, onAddDesktop }: MobileProps & {
  picker?: DesktopPicker;
  onAddDesktop?: () => void;
}) {
  const [tab, select] = useState(0);
  const viewKey = "companion.views." + feed.me;
  const [views, setViews] = useState<Record<number, string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(viewKey) ?? "{}");
      // Only Projects and Needs Attention can restore a conversation.
      return { 0: saved[0] ?? "", 1: saved[1] ?? "" };
    } catch { return { 0: "", 1: "" }; }
  });
  useEffect(() => {
    if (feed.me) try { localStorage.setItem(viewKey, JSON.stringify(views)); } catch { /* Session only. */ }
  }, [feed.me, viewKey, views]);
  const [device, filterDevice] = useState("");
  const projectView = useListing(feed.me,false);
  const attentionView = useListing(feed.me,true);
  const returnFocus = useRef<Record<number,HTMLElement>>({});
  const [now,tick] = useState(()=>Date.now());
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),60000);
    return ()=>clearInterval(timer);
  },[]);
  const pinKey = "companion.pins." + feed.me;
  const [pins, setPins] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(pinKey) ?? "[]");
      if (Array.isArray(saved)) return saved.filter(id => typeof id === "string");
    } catch { /* Use session-only favorites when storage is unavailable. */ }
    return [];
  });
  function togglePin(id: string) {
    const next = pins.includes(id) ? pins.filter(p => p !== id) : [...pins, id];
    setPins(next);
    try { localStorage.setItem(pinKey, JSON.stringify(next)); } catch { /* Session only. */ }
  }
  const { shell, installed, active } = useMobileViewport();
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
  // Relay storage is already scoped by owner. Keep existing pins and views
  // stable when the desktop's display name changes.
  const hosted = !!relay;
  const all = useMemo(()=>desktops({threads:feed.threads}).map(d =>
    hosted ? { ...d, storageDevice: "Desktop" } : d),[feed.threads,hosted]);
  const hosts = [...new Set([...feed.peers.map(p => p.device), ...all.map(d => d.device)])];
  const items = relay?.items ?? hosts.map(id => ({ id, name: id, status: feed.online ? "Connected" : "Offline" }));
  const multiple = !relay && !device && hosts.length>1;
  const chosen = relay?.current ?? (device || (hosts.length===1 ? hosts[0] : ""));
  const desktopItems = !relay && (hosts.length>1 || device && !hosts.includes(device))
    ? [{id:"",name:"All desktops",status:feed.online ? hosts.length+" connected" : "Offline"},...items] : items;
  const access = multiple || !feed.online ? undefined : all.find(d=>relay || d.device===chosen)?.catalog?.access;
  const projectModel = useMemo(()=>
    projectList(all,device,projectView.filters,pins,projectView.view.sort,false,now),
    [all,device,projectView.filters,pins,projectView.view.sort,now]);
  const attentionModel = useMemo(()=>
    projectList(all,device,attentionView.filters,pins,attentionView.view.sort,true,now),
    [all,device,attentionView.filters,pins,attentionView.view.sort,now]);
  const { entries, projects, visibleProjects } = projectModel;
  const attention = entries.filter((e) => e.chat.project && needsAttention(e.chat));
  const urgent = attention.filter((e) => e.chat.actions.length);
  const targets: Target[] = projects.filter(({desktop, project}) => canCreate(desktop) && project.agents.length)
          .map(({ desktop, project }) => ({ desktop, project: project.id, agent: project.agents[0] }));
  const target = targets.find((t) => keyOf(t.desktop, t.project) === picker);
  const selectedProject = projects.find((p) => p.desktop === target?.desktop && p.project.id === target.project)
    ?.project;
  const options = selectedProject?.agents;
  const { repo, checkout, locationError } = resolveLocation(selectedProject, location, branch);
  const activeAgent =
    agent && !options?.includes(agent) ? "" : agent || target?.agent || "";
  function go(n: number, key = "") {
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
  useEffect(() => {
    for (const n of [0, 1]) {
      const key = views[n];
      const receipt = pending[key];
      if (receipt?.request.kind !== "archive" || !receipt.id) continue;
      if (feed.commands.some(c => c.id === receipt.id && c.status === "submitted")) {
        track(old => {
          if (old[key] !== receipt) return old;
          const next = { ...old };
          delete next[key];
          return next;
        });
        setViews(old => old[n] === key ? { ...old, [n]: "" } : old);
        if (n === tab) requestAnimationFrame(() => {
          const list = document.getElementById("companion-list-" + n);
          list?.querySelector<HTMLElement>("header button")?.focus({ preventScroll: true });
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
  useEffect(() => {
    if (!modern || !id || !readDevice || !thread) return;
    let closed = false;
    const read = () =>
      void client
        .prepare({ device: readDevice, thread }, { kind: "read", id, limit: 60 })
        .then(async (send) => {
          if (!closed) {
            await send();
            if (!closed) warn("");
          }
        })
        .catch(() => {
          if (!closed) warn("History request failed. Reopen to retry.");
        });
    read();
    const timer = setInterval(read, 60000);
    return () => {
      closed = true;
      clearInterval(timer);
    };
  }, [client, readDevice, thread, id, modern]);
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
        chat.actions.length || commandState(key, d, chat).blocked) return;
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
    const disabled = blocked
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
            : chat?.status === "running"
              ? "Waiting for the current response"
              : "";
    const otherDraft = !blocked && !submitted && !!remote.trim() && remote !== draft && (!draft || base !== remote);
    const source = base.trim() ? { draft: base } : {};
    const request = (text: string): Request =>
      dest
        ? { kind: "create", project: dest.project, agent: activeAgent, text, ...(inference && {inference}),
            ...(repo ? { worktree: { repo: repo.id, branch } } : checkout ? { worktree: { id: checkout.id } } : {}) }
        : switching
          ? { kind:"switchProvider", id:chat!.id, segment:chat!.segment!, agent:providerId, text, inference, ...source }
          : { kind: "send", id: chat!.id, segment:chat!.segment, text, ...(inference && {inference}), ...source };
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
              title={chat.actions.length ? "Resolve pending requests before archiving" : "Archive chat"}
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
            {offline && <p>Desktop offline. Reconnect to send.</p>}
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
            {p && (
              <small role="status">
                {p.error ||
                  (result?.startsWith("error:")
                    ? result.slice(6)
                    : status === "uncertain"
                      ? "Delivery uncertain. Check desktop history before sending again."
                      : status === "rejected"
                        ? "Rejected. Check permissions and refresh the conversation."
                        : status || "Sending…")}
                {status==="uncertain" && <button onClick={()=>track(old=>{
                  const next={...old};delete next[key];return next;
                })}>I checked history</button>}

              </small>
            )}
            {switching && !unavailable && <small role="status" className="switchNotice">
              Sending switches to {d.data.providers?.find(p=>p.id===providerId)?.label ?? providerId} and shares recent chat text.
              <button onClick={()=>resetSelection(key)} disabled={!!blocked}>Cancel</button>
            </small>}
            {!created && (d.data.access.send || visibleQueue(chat?.queue).length > 0) && (
              <ChatOptions catalog={d.data} agent={providerId} agents={(owner ?? selectedProject)?.agents ?? []}
                value={inference ?? (switching ? undefined : chat?.inference)} existing={!!entry}
                disabled={!!blocked || offline || chat?.status === "running"}
                queue={chat?.queue}
                queueBusy={!!blocked || offline}
                queueAct={d.data.access.send && chat ? (item, action) => {
                  void submit(key, d, { kind: "queue", id: chat.id, segment: chat.segment, item, action });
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
      select(0);
      relay.choose(id);
      return;
    }
    filterDevice(id);
    projectView.set(blank);
    attentionView.set(blank);
    setViews({});
    if (tab===3) select(0);
  }
  if (relay && relay.owner !== relay.current) return null;
  return (
    <div id="companion-shell" className="shell" ref={shell} data-installed={installed} data-mobile={active}>
      {error && <aside role="alert">{error} {feed.me.length===64 && <button onClick={disconnect}>My computers</button>}</aside>}
      {tabs.map(({ label, id: n }) => (
        <section key={label} hidden={tab !== n}>
          <div id={`companion-list-${n}`} className="list" hidden={!!views[n]}>
            {n != 2 && (
              <header>
                <h1>{label}{n===1 && <small className="queueCount">{attention.length}</small>}</h1>
                {n === 3 && <button id="add-desktop" onClick={onAddDesktop ?? (() => window.open("/", "_blank", "noopener"))}>
                  <Plus size={18}/> Add desktop
                </button>}
                {n === 0 && targets.some(t => visibleProjects.has(keyOf(t.desktop, t.project))) && (
                  <button className="startChat" aria-label="New chat" onClick={() => create()}>
                    <Plus size={18} /> New chat
                  </button>
                )}
              </header>
            )}
            {n === 3 && <>
              {!relay && (items.length > 1 || device) && (
                <button className="chatRow" aria-pressed={!device} onClick={() => openDesktop("")}>
                  <Monitor size={18}/><span>All desktops</span>{!device && <Check size={18}/>}
                </button>
              )}
              {items.map(item => {
                const active = item.id === (relay?.current ?? (device || (items.length === 1 ? items[0].id : "")));
                return <div key={item.id} className="flex items-center gap-2">
                  <button className="chatRow min-w-0" aria-pressed={active}
                    title={item.name} onClick={() => openDesktop(item.id)}>
                    <Monitor size={18}/><span>{item.name}<small>{item.status}</small></span>
                    {active ? <Check size={18}/> : <ChevronRight size={16}/>}
                  </button>
                  {relay && <button className="danger shrink-0" aria-label={`Forget ${item.name}`}
                    title="Forget desktop" aria-haspopup="dialog" onClick={() => relay.requestForget(item.id)}>
                    <Trash2 size={18}/>
                  </button>}
                </div>;
              })}
              {!items.length && <p>Open ce-ade on a desktop and enable Companion.</p>}
            </>}
            {(n === 0 || n === 1) && <CatalogList
              archiveAction={archiveAction}
              listing={n === 0 ? projectView : attentionView} model={n === 0 ? projectModel : attentionModel}
              now={now} pins={pins} pin={togglePin} create={create} open={key=>go(n,key)}
              empty={!feed.online ? "Offline · Waiting for a connection" :
                !items.length ? "Connect a desktop to get started." :
                device && !hosts.includes(device) ? "Desktop disconnected. Choose another desktop." :
                !all.length ? "Waiting for shared projects…" :
                !projects.length ? "Share projects from the desktop Companion panel to see them here." :
                n === 1 && !attention.length ? "Nothing needs your attention" : ""}
              desktop={<DesktopField items={desktopItems} value={chosen} choose={openDesktop}
                access={access} multiple={multiple}/>}
            />}
            {n === 2 && (
              <SettingsView
                devices={hosts}
                disconnect={disconnect}
                error={error}
                me={feed.me}
              />
            )}
          </div>
          {views[n] && conversation(n)}
        </section>
      ))}
      <BottomNavigation
        tab={tab}
        count={urgent.length}
        onTab={(n) => {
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
