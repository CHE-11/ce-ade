import { useEffect, useRef, useState } from "react";
import { useMobileViewport } from "../hooks/useMobileViewport";
import {
  ArrowLeft,
  History,
  X,
  ChevronRight,
  Folder,
  Plus,
  Search,
  Clock,
  Check,
  CircleAlert,
  MessageSquare,
  Star,
  Square,
} from "lucide-react";
import type { MobileProps } from "./Hosted";
import { BottomNavigation, tabs } from "./BottomNavigation";
import { SettingsView } from "./SettingsView";
import { ChatComposer, Timeline } from "./ConversationView";
import { needsAttention, type Catalog, type Chat, type Request } from "../lib/catalog";
import type { Feed } from "../lib/hosted";

type Row = Feed["threads"][number];
type Desktop = Row & { data: Catalog };
type Entry = { desktop: Desktop; chat: Chat; key: string };
type Target = { desktop: Desktop; project: string; agent: string };
type Pending = {
  id: string;
  request: Request;
  error?: string;
  draft?: string;
  action?: string;
  creating?: boolean;
};
function keyOf(d: Row, id: string) {
  return JSON.stringify([d.device, d.thread, id]);
}
function legacy(row: Row): Catalog {
  const ai = row.surface !== "Agent Chat";
  return {
    version: 2,
    seen: 0,
    ai: false,
    access: { create: false, send: row.remote !== false, decide: false },
    results: {},
    projects: ai ? [] : [{ id: row.thread, name: "Shared chat", agents: [] }],
    chats: [
      {
        id: row.thread,
        agent: row.surface,
        title: row.title,
        messages: row.messages,
        project: ai ? "" : row.thread,
        updated: 0,
        actions: [],
        status: "idle",
      },
    ],
  };
}
export function desktops(feed: Feed) {
  const latest = new Map<string, Row>();
  for (const row of feed.threads)
    if (row.catalog?.version === 2 && row.catalog.seen >= (latest.get(row.device)?.catalog?.seen ?? 0))
      latest.set(row.device, row);
  return feed.threads
    .filter((r) => !r.catalog || latest.get(r.device) === r)
    .map((r) => ({ ...r, data: r.catalog ?? legacy(r) }));
}
function ChatRow({ entry, open }: { entry: Entry; open: () => void }) {
  const { chat, desktop } = entry;
  const Icon =
    chat.actions.length || ["failure", "attention"].includes(chat.status)
      ? CircleAlert
      : chat.status === "running"
        ? Clock
        : chat.status === "done"
          ? Check
          : MessageSquare;
  return (
    <button className="chatRow" onClick={open}>
      <Icon size={17} />
      <span title={chat.title}>
        {chat.title || "Untitled conversation"}
        <small>
          {[
            desktop.device,
            desktop.data.projects.find((p) => p.id === chat.project)?.name,
            chat.agent,
            chat.actions[0]?.title || chat.status,
            chat.updated ? new Date(chat.updated).toLocaleDateString() : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
      </span>
      <ChevronRight size={15} />
    </button>
  );
}
export function projectList(
  devices: Desktop[], device: string, projectFilter: string, listMode: string, pins: string[], query: string,
) {
  const needle = query.trim().toLowerCase();
  const names = [...new Set(devices.map(d => d.device))];
  const currentDevice = names.includes(device) ? device : "";
  const projects = devices.flatMap(desktop => desktop.data.projects.map(project => ({ desktop, project })));
  const available = projects.filter(({desktop}) => !currentDevice || desktop.device === currentDevice);
  const currentProject = available.some(({desktop, project}) => keyOf(desktop, project.id) === projectFilter)
    ? projectFilter : "";
  const visibleProjects = new Set<string>();
  const candidates = new Set<string>();
  for (const {desktop, project} of available) {
    const key = keyOf(desktop, project.id);
    if (currentProject && key !== currentProject) continue;
    if (listMode === "Pinned" && !pins.includes(key)) continue;
    candidates.add(key);
    if (project.name.toLowerCase().includes(needle)) visibleProjects.add(key);
  }
  const entries = devices
    .flatMap(desktop => desktop.data.chats.map(chat => ({desktop, chat, key: keyOf(desktop, chat.id)})))
    .sort((a,b) => b.chat.updated - a.chat.updated);
  const matching = entries.filter(({desktop, chat}) => {
    const key = keyOf(desktop, chat.project);
    return candidates.has(key) && (visibleProjects.has(key) || chat.title.toLowerCase().includes(needle));
  });
  for (const {desktop, chat} of matching) visibleProjects.add(keyOf(desktop, chat.project));
  return {entries, projects, names, currentDevice, available, currentProject, visibleProjects, matching, needle};
}
function canCreate(d: Desktop) {
  return d.data.access.create && d.data.access.send;
}
function accessSummary(d: Desktop) {
  const a = d.data.access;
  const actions = [a.send && "Send", canCreate(d) && "New chats", a.decide && "Decisions", a.stop && "Stop"];
  return actions.filter(Boolean).join(" · ") || "Read only";
}
export function CompanionShell({ direct, client, feed, error, disconnect }: MobileProps) {
  const [tab, select] = useState(0);
  const viewKey = "companion.views." + feed.me;
  const [views, setViews] = useState<Record<number, string>>(() => {
    try { return JSON.parse(localStorage.getItem(viewKey) ?? "null") ?? { 2: "new" }; }
    catch { return { 2: "new" }; }
  });
  useEffect(() => {
    if (feed.me) try { localStorage.setItem(viewKey, JSON.stringify(views)); } catch { /* Session only. */ }
  }, [feed.me, viewKey, views]);
  const historyDialog = useRef<HTMLDialogElement>(null);
  const aiInput = useRef<HTMLTextAreaElement>(null);
  const [query, search] = useState("");
  const [device, filterDevice] = useState("");
  const [projectFilter, filterProject] = useState("");
  const [listMode, switchList] = useState("All");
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
  const searchField = useRef<HTMLInputElement>(null);
  const { shell, installed, active } = useMobileViewport();
  const [expanded, toggle] = useState<Record<string, boolean>>({});
  const [historyError, warn] = useState("");
  const [drafts, write] = useState<Record<string, string>>({});
  const [pending, track] = useState<Record<string, Pending>>({});
  const [choices, configure] = useState<Record<number, { picker: string; agent: string; serial: string }>>(
    {},
  );
  const { picker, agent, serial } = choices[tab] ?? {};
  function pick(value: string) {
    configure((old) => ({ ...old, [tab]: { ...old[tab], picker: value, agent: "" } }));
  }
  function choose(value: string) {
    configure((old) => ({ ...old, [tab]: { ...old[tab], agent: value } }));
  }
  const locks = useRef(new Set<string>());
  const devices = desktops(feed);
  const { entries, projects, names, currentDevice, available, currentProject, visibleProjects, matching, needle } =
    projectList(devices, device, projectFilter, listMode, pins, query);
  const attention = entries.filter((e) => e.chat.project && needsAttention(e.chat));
  const urgent = attention.filter((e) => e.chat.actions.length);
  const targets: Target[] =
    tab === 2
      ? devices.filter((d) => d.data.ai && canCreate(d)).map((desktop) => ({ desktop, project: "", agent: "AI Chat" }))
      : projects.filter(({desktop, project}) => canCreate(desktop) && project.agents.length)
          .map(({ desktop, project }) => ({ desktop, project: project.id, agent: project.agents[0] }));
  // Bind an empty AI draft to its original desktop even if the next update reorders devices.
  if (tab === 2 && targets.length && !targets.some(t => keyOf(t.desktop, "") === picker))
    pick(keyOf(targets[0].desktop, ""));
  const target = targets.find((t) => keyOf(t.desktop, t.project) === picker);
  const aiHistory = entries.filter((e) => !e.chat.project);
  const options = projects.find((p) => p.desktop === target?.desktop && p.project.id === target.project)
    ?.project.agents;
  const activeAgent =
    tab === 2 ? "AI Chat" : agent && !options?.includes(agent) ? "" : agent || target?.agent || "";
  function go(n: number, key = "") {
    setViews((old) => ({ ...old, [n]: key }));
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
      draft: request.kind === "send" || request.kind === "create" ? request.text : undefined,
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
  // Advance only the draft that produced this receipt. Opening History must never redirect a later selection.
  if (views[tab] === "new" && target) {
    const draftKey = keyOf(target.desktop, ["new", serial, target.project, activeAgent].join("/"));
    const receipt = pending[draftKey];
    const result = receipt?.creating && target.desktop.data.results[receipt.id];
    const opened = result && entries.find((e) => e.desktop === target.desktop && e.chat.id === result);
    if (opened) {
      go(tab, opened.key);
      if (tab === 2)
        configure((old) => ({
          ...old,
          2: { picker: keyOf(target.desktop, ""), agent: "AI Chat", serial: receipt.id },
        }));
    }
  }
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
  function row(e: Entry, n: number) {
    return <ChatRow key={e.key} entry={e} open={() => go(n, e.key)} />;
  }
  function conversation(n: number) {
    const fresh = views[n] === "new";
    const entry = entries.find((e) => e.key === views[n]);
    const dest = fresh && n === tab ? target : undefined;
    const d = entry?.desktop ?? dest?.desktop;
    const key =
      entry?.key ?? (dest ? keyOf(dest.desktop, ["new", serial, dest.project, activeAgent].join("/")) : "");
    const p = pending[key];
    const result = d?.data.results[p?.id];
    const created =
      p?.creating && result && !result.startsWith("error:")
        ? entries.find((e) => e.desktop === d && e.chat.id === result)
        : undefined;
    const chat = entry?.chat ?? created?.chat;
    const status = feed.commands.find((c) => c.id === p?.id)?.status;
    const waiting =
      p && !p.error && !result && !["submitted", "rejected", "uncertain"].includes(status ?? "");
    const blocked =
      waiting ||
      !!(p?.creating && status === "submitted" && !result) ||
      status === "uncertain" ||
      !!(p?.action && chat?.actions.some((a) => a.id === p.action) && status === "submitted");
    const draft = drafts[key] ?? "";
    const submitted =
      p?.draft === draft &&
      !!p.draft &&
      !result?.startsWith("error:") &&
      (status === "submitted" || !!created);
    const offline = !feed.online || !d;
    const disabled = blocked
      ? "Waiting for delivery"
      : !d?.data.access.send
        ? "Sending is disabled on desktop"
        : fresh && !d.data.access.create
          ? "Creation is disabled on desktop"
          : fresh && !activeAgent
            ? "No available agent"
            : chat?.status === "running"
              ? "Waiting for the current response"
              : "";
    const request = (text: string): Request =>
      dest
        ? { kind: "create", project: dest.project, agent: activeAgent, text }
        : { kind: "send", id: chat!.id, text };
    return (
      <div className="conversation" hidden={!views[n]}>
        <header>
          {n === 2 ? (
            <button
              id="ai-history-open"
              aria-haspopup="dialog"
              aria-label="History"
              onClick={() => historyDialog.current?.showModal()}
            >
              <History size={20} />
            </button>
          ) : (
            <button aria-label="Back" onClick={() => go(n)}>
              <ArrowLeft size={20} />
            </button>
          )}
          <div className="identity">
            {n === 2 ? <h1>{chat?.title || "AI Chat"}</h1> : <strong>{chat?.title || "New chat"}</strong>}
            <small>
              {[
                d?.device,
                d?.data.projects.find((p) => p.id === chat?.project)?.name,
                chat?.agent || activeAgent,
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </div>
          {d && chat?.stopTurn && d.data.access.stop && (
            <button
              className="danger"
              aria-label="Stop running chat"
              disabled={!!blocked || !!offline || (p?.request.kind === "stop" && p.request.turn === chat.stopTurn && status === "submitted")}
              onClick={() => {
                if (chat.stopTurn && window.confirm("Stop the current response in " + chat.title + "?"))
                  void submit(key, d, {kind:"stop", id:chat.id, turn:chat.stopTurn});
              }}
            >
              <Square size={15} fill="currentColor" /> Stop
            </button>
          )}
          {n === 2 && targets.length > 0 && (
            <button
              id="ai-new"
              aria-label="New chat"
              onClick={() => {
                go(2, "new");
                requestAnimationFrame(() => aiInput.current?.focus());
              }}
            >
              <Plus size={20} />
            </button>
          )}
        </header>
        {!d ? (
          <p>
            {fresh
              ? "Open History to read shared chats. To start one, enable AI Chat and new chats on the desktop."
              : "Conversation unavailable."}
          </p>
        ) : (
          <>
            {historyError && modern && <p role="alert">{historyError}</p>}
            {offline && <p>Desktop offline. Reconnect to send.</p>}
            {fresh && !created && (n !== 2 || targets.length > 1) && (
              <>
                <label>
                  {n === 2 ? "Desktop" : "Project"}
                  <select
                    disabled={!!blocked}
                    value={keyOf(d, dest!.project)}
                    onChange={(e) => {
                      pick(e.target.value);
                    }}
                  >
                    {targets.map((t) => (
                      <option key={keyOf(t.desktop, t.project)} value={keyOf(t.desktop, t.project)}>
                        {t.desktop.device} {t.desktop.data.projects.find((p) => p.id === t.project)?.name}
                      </option>
                    ))}
                  </select>
                </label>
                {options && (
                  <label>
                    Agent
                    <select
                      disabled={!!blocked}
                      value={activeAgent ?? ""}
                      onChange={(e) => choose(e.target.value)}
                    >
                      {options.map((a) => (
                        <option key={a}>{a}</option>
                      ))}
                    </select>
                  </label>
                )}
              </>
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
                ) : n === 2 ? (
                  <div className="starters">
                    <h2>What can I help with?</h2>
                    {[
                      ["Explain a concept", "Explain this concept with a simple example: "],
                      ["Plan a project", "Help me break this project into milestones: "],
                      ["Review an idea", "Review this idea and suggest improvements: "],
                    ].map(([label, prompt]) => (
                      <button
                        key={label}
                        disabled={!!blocked}
                        onClick={() => {
                          write((old) => ({ ...old, [key]: prompt + (submitted ? "" : draft) }));
                          aiInput.current?.focus();
                          requestAnimationFrame(() =>
                            aiInput.current?.setSelectionRange(prompt.length, prompt.length),
                          );
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p>Start a conversation on {d.device}.</p>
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
            {!created && (
              <ChatComposer
                inputRef={n === 2 ? aiInput : undefined}
                draft={submitted ? "" : draft}
                write={(v) => {
                  if (submitted) track((old) => ({ ...old, [key]: { ...old[key], draft: undefined } }));
                  write((old) => ({ ...old, [key]: v }));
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
  return (
    <div id="companion-shell" className="shell" ref={shell} data-installed={installed} data-mobile={active}>
      {error && <aside role="alert">{error} {feed.me.length===64 && <button onClick={disconnect}>My computers</button>}</aside>}
      {tab!==3 && !error && <aside role="status">{!feed.online?direct ? "Desktop offline. Reconnecting…" : "Relay disconnected. Reconnecting…":
        !feed.peers.length?"Desktop offline. Open ce-ade and enable Companion.":
        "Connected · "+feed.peers.map(p=>p.device).join(", ")}</aside>}
      {tabs.map((label, n) => (
        <section key={label} hidden={tab !== n}>
          <div id={`companion-list-${n}`} className="list" hidden={!!views[n]}>
            {n !== 3 && (
              <header>
                <h1>{label}</h1>
                {n === 0 && targets.some(t => visibleProjects.has(keyOf(t.desktop, t.project))) && (
                  <button aria-label="New chat" onClick={() => create()}>
                    <Plus size={18} /> New chat
                  </button>
                )}
              </header>
            )}
            {n === 0 && (
              <>
                <div className="search">
                  <Search size={17} />
                  <input
                    id="project-search"
                    ref={searchField}
                    type="search"
                    placeholder="Search projects and chats"
                    aria-label="Search projects and chats"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                  {query && (
                    <button
                      id="clear-project-search"
                      aria-label="Clear search"
                      onClick={() => {
                        search("");
                        searchField.current?.focus({ preventScroll: true });
                      }}
                    >
                      <X size={16} />
                    </button>
                  )}
                </div>
                <div className="projectFilters">
                  {names.length > 1 && <select aria-label="Filter by desktop" value={currentDevice}
                    onChange={e => { filterDevice(e.target.value); filterProject(""); }}>
                    <option value="">All desktops</option>
                    {names.map(name => <option key={name}>{name}</option>)}
                  </select>}
                  <select aria-label="Filter by project" value={currentProject} onChange={e => filterProject(e.target.value)}>
                    <option value="">All projects</option>
                    {available.map(({desktop, project}) => (
                      <option key={keyOf(desktop, project.id)} value={keyOf(desktop, project.id)}>
                        {project.name}{!currentDevice && names.length > 1 ? " · " + desktop.device : ""}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="projectViews" role="group" aria-label="Project view">
                  {["All", "Pinned", "Recent"].map(mode => (
                    <button key={mode} aria-pressed={mode === listMode} onClick={() => switchList(mode)}>{mode}</button>
                  ))}
                </div>
                {!projects.length ? <p>Share projects from the desktop Companion panel to see them here.</p>
                  : !visibleProjects.size ? <p>{listMode === "Pinned" && !needle ? "Star a project in All to pin it here." : "No matching projects or chats."}</p>
                  : listMode === "Recent" && !matching.length && <p>No recent chats.</p>}
                {listMode === "Recent" ? matching.slice(0, 30).map(e => row(e, n)) : devices.map((d) => (
                  (!currentDevice || currentDevice === d.device) &&
                  (d.data.projects.some(p => visibleProjects.has(keyOf(d, p.id))) || (!d.data.projects.length && d.data.ai)) &&
                  <div key={keyOf(d, "")}>
                    <h2>{d.device}</h2>
                    <small>{accessSummary(d)}{d.data.ai && " · AI Chat"}</small>
                    {d.data.projects.map((project) => {
                      const projectKey = keyOf(d, project.id);
                      if (!visibleProjects.has(projectKey)) return null;
                      const pinned = pins.includes(projectKey);
                      const chats = matching.filter(e => e.desktop === d && e.chat.project === project.id);
                      return (
                        <div className="project" key={project.id}>
                          <details
                            open={!!needle || !!currentProject || (expanded[projectKey] ?? visibleProjects.size < 5)}
                            onToggle={(event) => {
                              if (needle || currentProject) return;
                              const open = event.currentTarget.open;
                              toggle((previous) => ({ ...previous, [keyOf(d, project.id)]: open }));
                            }}
                          >
                            <summary>
                              <Folder size={17} />
                              {project.name}
                              <small>{chats.length}</small>
                            </summary>
                            {chats.map((e) => row(e, n))}
                            {!chats.length && <p>No chats yet</p>}
                          </details>
                          <div className="projectActions">
                            <button aria-label={(pinned ? "Unpin " : "Pin ") + project.name} aria-pressed={pinned}
                              onClick={() => togglePin(projectKey)}>
                              <Star size={17} fill={pinned ? "currentColor" : "none"} />
                            </button>
                          {canCreate(d) && project.agents.length > 0 && (
                            <button
                              aria-label={"New chat in " + project.name}
                              onClick={() => create(keyOf(d, project.id))}
                            >
                              <Plus size={18} />
                            </button>
                          )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </>
            )}
            {n === 1 && (
              <>
                {urgent.length > 0 && (
                  <>
                    <h2>Waiting for you</h2>
                    {urgent.map((e) => row(e, n))}
                  </>
                )}
                {attention.length > urgent.length && (
                  <>
                    <h2>Activity</h2>
                    {attention.filter((e) => !e.chat.actions.length).map((e) => row(e, n))}
                  </>
                )}
                {!attention.length && (
                  <div className="empty">
                    <Check />
                    <p>Nothing needs your attention</p>
                  </div>
                )}
              </>
            )}
            {n === 3 && (
              <SettingsView
                devices={[...new Set(devices.map((d) => d.device))]}
                direct={direct}
                disconnect={disconnect}
                error={error}
                me={feed.me}
              />
            )}
          </div>
          {views[n] && conversation(n)}
        </section>
      ))}
      <dialog
        className="ai-history"
        id="ai-history"
        aria-labelledby="ai-history-title"
        ref={historyDialog}
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
      >
        <div>
          <header>
            <h2 id="ai-history-title">History</h2>
            <button aria-label="Close history" onClick={() => historyDialog.current?.close()}>
              <X size={18} />
            </button>
          </header>
          {!aiHistory.length && <p>No AI conversations yet.</p>}
          {aiHistory.map((e) => (
            <button
              className="chatRow"
              key={e.key}
              aria-current={views[2] === e.key ? "true" : undefined}
              onClick={() => {
                historyDialog.current?.close();
                go(2, e.key);
              }}
            >
              <span>
                {e.chat.title}
                <small>
                  {e.desktop.device} ·{" "}
                  {e.chat.updated ? new Date(e.chat.updated).toLocaleString() : e.chat.status}
                </small>
              </span>
            </button>
          ))}
        </div>
      </dialog>
      <BottomNavigation
        tab={tab}
        count={urgent.length}
        onTab={(n) => {
          if (n === tab) {
            if (n === 2) historyDialog.current?.showModal();
            else if (views[n]) go(n);
            else document.getElementById(`companion-list-${n}`)?.scrollTo({ top: 0 });
          }
          select(n);
        }}
      />
    </div>
  );
}
