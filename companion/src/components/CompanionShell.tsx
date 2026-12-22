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
} from "lucide-react";
import type { MobileProps } from "./Hosted";
import { BottomNavigation, tabs } from "./BottomNavigation";
import { SettingsView } from "./SettingsView";
import { ChatComposer, Timeline } from "./ConversationView";
import { needsAttention, type Catalog, type Chat, type Request } from "../lib/catalog";
import type { Feed, Client } from "../lib/hosted";

type Row = Feed["threads"][number];
type Desktop = Row & { data: Catalog };
type Entry = { desktop: Desktop; chat: Chat; key: string };
type Target = { desktop: Desktop; project: string; agent: string };
type Pending = {
  id: string;
  retry?: Awaited<ReturnType<Client["prepare"]>>;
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
    access: { create: false, send: true, decide: false },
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
export function CompanionShell({ client, feed, error, disconnect }: MobileProps) {
  const [tab, select] = useState(0);
  const [views, setViews] = useState<Record<number, string>>({ 2: "new" });
  const historyDialog = useRef<HTMLDialogElement>(null);
  const aiInput = useRef<HTMLTextAreaElement>(null);
  const [query, search] = useState("");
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
  const entries = devices
    .flatMap((desktop) => desktop.data.chats.map((chat) => ({ desktop, chat, key: keyOf(desktop, chat.id) })))
    .sort((a, b) => b.chat.updated - a.chat.updated);
  const attention = entries.filter((e) => e.chat.project && needsAttention(e.chat));
  const urgent = attention.filter((e) => e.chat.actions.length);
  const projects = devices.flatMap((desktop) =>
    desktop.data.projects.map((project) => ({ desktop, project })),
  );
  const targets: Target[] =
    tab === 2
      ? devices.filter((d) => d.data.ai).map((desktop) => ({ desktop, project: "", agent: "AI Chat" }))
      : projects.map(({ desktop, project }) => ({ desktop, project: project.id, agent: project.agents[0] }));
  // Bind an empty AI draft to its original desktop even if the next poll reorders devices.
  if (tab === 2 && !picker && targets.length) pick(keyOf(targets[0].desktop, ""));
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
    const first = targets[0];
    const dest = project || (first ? keyOf(first.desktop, first.project) : "");
    const initial = targets.find((t) => keyOf(t.desktop, t.project) === dest);
    configure((old) => ({
      ...old,
      [tab]: { picker: dest, agent: initial?.agent ?? "", serial: crypto.randomUUID() },
    }));
    go(tab, "new");
  }
  async function submit(key: string, d: Desktop, request: Request, prior?: Pending) {
    if (locks.current.has(key)) return;
    locks.current.add(key);
    let retry = prior?.retry;
    const next: Pending = {
      id: "",
      creating: request.kind === "create",
      action: request.kind === "decide" ? request.action : undefined,
      draft: request.kind === "send" || request.kind === "create" ? request.text : undefined,
    };
    track((old) => ({ ...old, [key]: next }));
    try {
      retry ??= await client.prepare(d, d.catalog ? request : request.kind === "send" ? request.text : "");
      await retry();
      const id = retry.id;
      track((old) => ({ ...old, [key]: { ...next, id } }));
    } catch (e) {
      track((old) => ({ ...old, [key]: { ...next, retry, error: String(e) } }));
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
      p && !p.error && !result && !["submitted", "rejected", "uncertain", "reviewed"].includes(status ?? "");
    const blocked =
      waiting ||
      !!(p?.creating && status === "submitted" && !result) ||
      status === "uncertain" ||
      !!p?.retry ||
      !!(p?.action && chat?.actions.some((a) => a.id === p.action) && status === "submitted");
    const draft = drafts[key] ?? "";
    const submitted =
      p?.draft === draft &&
      !!p.draft &&
      !result?.startsWith("error:") &&
      (status === "submitted" || !!created);
    const offline = d?.catalog && Date.now() - d.data.seen > 60000;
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
          {n === 2 && (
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
              ? "Enable all-project sharing on the desktop to start a chat."
              : "Conversation unavailable."}
          </p>
        ) : (
          <>
            {historyError && modern && <p role="alert">{historyError}</p>}
            {offline && <p>Desktop offline or sync delayed. Messages will queue.</p>}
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
                      ? "Check desktop history and resume the queue there."
                      : status === "rejected"
                        ? "Rejected. Check permissions and refresh the conversation."
                        : status === "reviewed"
                          ? "Queue resumed without replay. Check history before sending again."
                          : status || "Queued")}
                {p.retry && (
                  <button onClick={() => void submit(key, d, request(draft), p)}>Retry delivery</button>
                )}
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
  const needle = query.trim().toLowerCase();
  return (
    <div id="companion-shell" className="shell" ref={shell} data-installed={installed} data-mobile={active}>
      {error && <aside role="alert">Reconnecting… {error}</aside>}
      {tabs.map((label, n) => (
        <section key={label} hidden={tab !== n}>
          <div id={`companion-list-${n}`} className="list" hidden={!!views[n]}>
            {n !== 3 && (
              <header>
                <h1>{label}</h1>
                {n !== 1 && (
                  <button aria-label="New chat" onClick={() => create()}>
                    <Plus size={21} />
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
                {needle &&
                  !projects.some(({ project }) => project.name.toLowerCase().includes(needle)) &&
                  !entries.some((e) => e.chat.project && e.chat.title.toLowerCase().includes(needle)) && (
                    <p>No matching projects or chats.</p>
                  )}
                {!projects.length && (
                  <p>Enable Share all projects in the desktop Companion panel to see projects here.</p>
                )}
                {devices.map((d) => (
                  <div key={keyOf(d, "")}>
                    <h2>{d.device}</h2>
                    {!d.catalog && (
                      <p>Single chat shared. Update or enable all projects for more features.</p>
                    )}
                    {d.data.projects.map((project) => {
                      const matches = project.name.toLowerCase().includes(needle);
                      const chats = entries.filter(
                        (e) =>
                          e.desktop === d &&
                          e.chat.project === project.id &&
                          (matches || e.chat.title.toLowerCase().includes(needle)),
                      );
                      if (!matches && !chats.length) return null;
                      return (
                        <div className="project" key={project.id}>
                          <details
                            open={!!needle || (expanded[keyOf(d, project.id)] ?? projects.length < 5)}
                            onToggle={(event) => {
                              if (needle) return;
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
                          {d.catalog && (
                            <button
                              aria-label={"New chat in " + project.name}
                              onClick={() => create(keyOf(d, project.id))}
                            >
                              <Plus size={18} />
                            </button>
                          )}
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
