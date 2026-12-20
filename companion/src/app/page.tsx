"use client";
import { useState, useEffect, useRef } from "react";
import {
  Menu,
  ChevronRight,
  KeyRound,
  Plus,
  SquareTerminal,
  Send,
  X,
  Settings2,
} from "lucide-react";
import { ChatTimeline } from "../components/ChatTimeline";

import {
  api,
  authenticate,
  Locked,
  origin,
  watch,
  type Snapshot,
  type Chat,
} from "../lib/api";
import { Review, Patch } from "../components/Review";
import {
  push,
  reconcilePush,
  notificationTarget,
  updateBadge,
} from "../lib/push";
import { sendCommand, Rejected } from "../lib/api";
import { reserveCommand } from "../lib/retry";

const active = (c: Chat) => ["Running", "Editing"].includes(c.status);
const route = encodeURIComponent;
function describe(e: unknown) {
  return e instanceof Error ? e.message : "Connection failed";
}
export default function Companion() {
  const [preferences, remember] = useState<string[]>([]);
  const [state, set] = useState<Snapshot>(),
    [offline, disconnect] = useState(true),
    [preview, demo] = useState(false),
    [error, warn] = useState(""),
    [tick, refresh] = useState(0),
    [busy, lock] = useState(false),
    [page, go] = useState("Chat"),
    [selected, select] = useState(""),
    [query, search] = useState(""),
    [project, choose] = useState(""),
    [agent, provider] = useState(""),
    [drafts, edit] = useState<Record<string, string>>({}),
    [hosts, save] = useState<string[]>([]),
    [theme, toggle] = useState("auto");
  const pending = useRef(false);
  function reset() {
    set(undefined);
    edit({});
    select("");
    go("Chat");
    choose("");
    search("");
    remember([]);
  }
  useEffect(() => {
    if (preview) return;
    let initial = true;
    return watch(
      (data) => {
        if (initial) {
          initial = false;
          const saved = localStorage.getItem("mobile.project");
          if (saved && data.projects.some((p) => p.id === saved)) {
            choose((previous) => previous || saved);
            select(
              (previous) =>
                previous || localStorage.getItem("mobile.chat." + saved) || "",
            );
          }
        }
        set(data);
        edit((previous) =>
          Object.fromEntries(
            Object.entries(previous).filter(([id]) =>
              data.chats.some((c) => c.id === id),
            ),
          ),
        );
        disconnect(false);
        warn("");
        const target = notificationTarget();
        if (target && data.chats.some((c) => c.id === target)) {
          select(target);
          choose(data.chats.find((c) => c.id === target)!.project);
          go("Chat");
          history.replaceState(null, "", "/");
        }
      },
      (e) => {
        if (e instanceof Locked) reset();
        disconnect(true);
        warn(describe(e));
      },
    );
  }, [preview, tick]);
  const pushKey = state?.pushKey;
  const unread =
    state?.chats.reduce((sum, c) => sum + c.requests.length, 0) ?? 0;
  useEffect(() => {
    if (!preview) void updateBadge(unread);
  }, [unread, preview]);
  useEffect(() => {
    if (!pushKey || offline || preview) return;
    let live = true;
    const sync = () => {
      if (!document.hidden)
        void reconcilePush(pushKey)
          .then((x) => {
            if (live) remember(x);
          })
          .catch(() => {
            if (live) warn("Unable to sync notification preferences.");
          });
    };
    function message(event: MessageEvent) {
      if (event.data?.type === "reconcile-push") sync();
    }
    sync();
    document.addEventListener("visibilitychange", sync);
    navigator.serviceWorker?.addEventListener("message", message);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", sync);
      navigator.serviceWorker?.removeEventListener("message", message);
    };
  }, [pushKey, offline, preview]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    Promise.resolve().then(() =>
      save(JSON.parse(localStorage.getItem("hosts") || "[]").map(origin)),
    );
  }, []);
  async function attempt(fn: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    lock(true);
    warn("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof Locked) reset();
      warn(describe(e));
    } finally {
      pending.current = false;
      lock(false);
    }
  }
  function auth(register = false) {
    void attempt(async () => {
      await authenticate(register);
      if (register) {
        warn("Key registered. Enroll your spare before signing in.");
        return;
      }
      refresh((n) => n + 1);
    });
  }

  useEffect(() => {
    const viewport = window.visualViewport;
    function resize() {
      document.documentElement.style.setProperty(
        "--keyboard",
        Math.max(
          0,
          innerHeight -
            (viewport?.height ?? innerHeight) -
            (viewport?.offsetTop ?? 0),
        ) + "px",
      );
    }
    viewport?.addEventListener("resize", resize);
    return () => viewport?.removeEventListener("resize", resize);
  }, []);
  const chosen =
    state?.projects.find((p) => p.id === project) ?? state?.projects[0];
  const list = (state?.chats ?? []).filter((c) => c.project === chosen?.id);
  const chat = list.find((c) => c.id === selected) ?? list[0];

  function openChat(id: string, path = chosen?.id) {
    if (path) {
      choose(path);
      if (!preview) {
        localStorage.setItem("mobile.project", path);
        localStorage.setItem("mobile.chat." + path, id);
      }
    }
    select(id);
    go("Chat");
    search("");
  }
  const alert = error && <aside role="alert">{error}</aside>;
  if (!state)
    return (
      <main className="gate">
        <section>
          <SquareTerminal size={42} />
          <small>CE-ADE / COMPANION</small>
          <h1>Connect to your desktop</h1>
          <p>Use your physical security key to open a private session.</p>
          {alert}
          <button className="primary" disabled={busy} onClick={() => auth()}>
            <KeyRound />
            Sign in with security key
          </button>
          <button disabled={busy} onClick={() => auth(true)}>
            Register a key during desktop setup
          </button>
          {process.env.NODE_ENV === "development" && (
            <button
              onClick={async () => {
                const m = await import("#companion-demo");
                demo(true);
                set(m.demo());
                disconnect(false);
                warn("");
              }}
            >
              Explore demo
            </button>
          )}
        </section>
      </main>
    );
  const data = state,
    current = data.agents.find((a) => a.id === agent) ?? data.agents[0];
  const title = (c: Chat) =>
    data.projects.find((p) => p.id === c.project)?.name;
  const update = (c: Chat) =>
    set(
      (s) => s && { ...s, chats: [c, ...s.chats.filter((x) => x.id !== c.id)] },
    );
  function command(
    path: string,
    body: object,
    simulate: () => void,
    done?: (r: { id: string }) => void,
  ) {
    if (offline) return;
    void attempt(async () => {
      if (preview) {
        simulate();
        return;
      }
      const decision = /^(approvals|questions)\//.test(path);
      const target = body as {
        turn?: string;
        revision?: string;
        decision?: string;
      };
      const signature = JSON.stringify([
        data.desktop,
        data.epoch,
        path,
        decision ? [target.turn, target.revision] : body,
      ]);
      const { ticket, release } = await reserveCommand(signature, path, body);
      const sensitive = ["alwaysProject", "alwaysAny", "never"].includes(
        target.decision ?? "",
      );
      if (sensitive && !data.capabilities?.actionVerification) {
        release();
        throw Error(
          "Use the desktop for persistent permissions until reauthentication is supported.",
        );
      }
      const result = await sendCommand(ticket, sensitive).catch((e) => {
        if (
          (e instanceof Rejected && [400, 403, 410, 422].includes(e.status)) ||
          (e instanceof DOMException && e.name === "NotAllowedError")
        )
          release();
        refresh((n) => n + 1);
        throw e;
      });
      if (!decision) release();
      done?.(result);
      refresh((n) => n + 1);
    });
  }
  function row(c: Chat) {
    return (
      <button className="row" key={c.id} onClick={() => openChat(c.id)}>
        <span className={"dot " + c.status} />
        <div>
          <strong>{c.title}</strong>
          <p>{c.activity}</p>
          <small>
            {c.agent} · {title(c)} ·{" "}
            {Math.max(0, Math.round((c.updated - c.started) / 60000))} min ·{" "}
            {new Date(c.updated).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </small>
        </div>
        <ChevronRight />
      </button>
    );
  }
  const blocked = busy || offline;
  const capabilities = data.agents.find((a) => a.id === chat?.agent);

  const filtered = list
    .filter((c) => c.title.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => b.updated - a.updated);
  return (
    <main className="mobile">
      <header>
        <button
          aria-label={page === "Chat" ? "Conversations" : "Back to chat"}
          onClick={() => go(page === "Chat" ? "Drawer" : "Chat")}
        >
          {page === "Chat" ? <Menu /> : <X />}
        </button>
        <div className="identity">
          <strong>
            CE-ADE{" "}
            <span
              aria-label={offline ? "Offline" : "Online"}
              className={"dot " + (offline ? "" : "Running")}
            />
          </strong>
          <small>
            {chosen?.name} · {chat?.agent ?? data.name}
          </small>
        </div>
        <button aria-label="New chat" onClick={() => go("New chat")}>
          <Plus />
        </button>
      </header>
      {alert}
      {offline && <aside>Reconnecting… Check Tailscale and CE-ADE.</aside>}
      {page === "Drawer" && (
        <section className="drawer">
          <button className="secondary" onClick={() => go("More")}>
            <Settings2 />
            {data.name} · Desktops and notifications
          </button>
          <label>
            Project
            <select
              value={chosen?.id ?? ""}
              onChange={(e) => {
                const id = e.target.value;
                openChat(localStorage.getItem("mobile.chat." + id) || "", id);
              }}
            >
              {data.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button className="secondary" onClick={() => go("New chat")}>
            <Plus />
            New chat
          </button>
          <input
            type="search"
            placeholder="Search conversations"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {filtered.map((c, i) => {
            const date = new Date(c.updated).toLocaleDateString();
            return (
              <div key={c.id}>
                {(!i ||
                  date !==
                    new Date(filtered[i - 1].updated).toLocaleDateString()) && (
                  <h2>{date}</h2>
                )}
                {row(c)}
              </div>
            );
          })}
          {!filtered.length && <p>No matching conversations</p>}
        </section>
      )}
      {page === "Chat" && chat && (
        <>
          <div className="thread">
            <h1>{chat.title}</h1>
            <p>{chat.activity}</p>
            <ChatTimeline
              key={chat.id}
              chat={chat}
              pages={!!data.capabilities?.historyPages}
              disabled={blocked}
              locked={reset}
            />
            {chat.files.length > 0 && (
              <section>
                <h2>Changes · {chat.files.length}</h2>
                {chat.files.map((f) => (
                  <Patch key={f.revision + f.path} file={f} />
                ))}
              </section>
            )}
            <fieldset disabled={blocked}>
              {chat.requests.map((r) => (
                <Review
                  key={JSON.stringify([chat.id, chat.turn, r.id, r.revision])}
                  item={r}
                  submit={(body) =>
                    command(
                      (r.questions ? "questions/" : "approvals/") + route(r.id),
                      {
                        ...body,
                        chat: chat.id,
                        turn: chat.turn,
                        revision: r.revision,
                      },
                      () =>
                        update({
                          ...chat,
                          requests: chat.requests.filter((x) => x.id !== r.id),
                          activity: "Response sent",
                          status: "Running",
                        }),
                    )
                  }
                />
              ))}
              {(active(chat) || chat.requests.length > 0) &&
                capabilities?.cancel && (
                  <button
                    className="secondary"
                    onClick={() =>
                      command(
                        "turns/" + route(chat.turn) + "/cancel",
                        { chat: chat.id },
                        () =>
                          update({
                            ...chat,
                            status: "Cancelled",
                            activity: "Stopped",
                            requests: [],
                          }),
                      )
                    }
                  >
                    Stop turn
                  </button>
                )}
            </fieldset>
          </div>
          <fieldset disabled={blocked}>
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                const text = drafts[chat.id]?.trim();
                if (!text) return;
                const clear = () =>
                  edit((v) =>
                    v[chat.id]?.trim() === text ? { ...v, [chat.id]: "" } : v,
                  );
                command(
                  "chats/" + route(chat.id) + "/messages",
                  { text, turn: chat.turn },
                  () => {
                    update({
                      ...chat,
                      status: "Running",
                      turn: crypto.randomUUID(),
                      activity: "Working on your request",
                      messages: [...chat.messages, { role: "You", text }],
                    });
                    clear();
                  },
                  clear,
                );
              }}
            >
              <textarea
                aria-label="Message"
                placeholder="Message agent…"
                rows={1}
                value={drafts[chat.id] ?? ""}
                onChange={(e) => edit({ ...drafts, [chat.id]: e.target.value })}
              />
              <button
                aria-label="Send"
                className="primary"
                disabled={
                  !drafts[chat.id]?.trim() ||
                  !!chat.requests.length ||
                  (active(chat) && !capabilities?.steer)
                }
              >
                <Send />
              </button>
            </form>
          </fieldset>
        </>
      )}
      {page === "Chat" && !chat && (
        <section className="empty">
          <SquareTerminal />
          <h1>{chosen ? "Start a conversation" : "No shared projects"}</h1>
          {chosen ? (
            <button className="primary" onClick={() => go("New chat")}>
              New chat
            </button>
          ) : (
            <p>Enable a project in desktop Companion settings.</p>
          )}
        </section>
      )}
      {page === "New chat" && <h1>New chat</h1>}
      {page === "New chat" && !current && (
        <p>Enable an agent on the desktop first.</p>
      )}
      {page === "New chat" && current && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fields = Object.fromEntries(
              new FormData(e.currentTarget),
            ) as Record<string, string>;
            command(
              "chats",
              fields,
              () => {
                const id = crypto.randomUUID();
                update({
                  id,
                  title: "New conversation",
                  agent: current.id,
                  project: fields.project,
                  status: "Idle",
                  activity: "Ready",
                  started: Date.now(),
                  updated: Date.now(),
                  turn: "",
                  files: [],
                  requests: [],
                  messages: [],
                });
                openChat(id, fields.project);
              },
              (r) => openChat(r.id, fields.project),
            );
          }}
        >
          <label>
            Project
            <select name="project" defaultValue={chosen?.id} required>
              {data.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Agent
            <select
              name="agent"
              value={current.id}
              onChange={(e) => provider(e.target.value)}
            >
              {data.agents.map((a) => (
                <option key={a.id}>{a.id}</option>
              ))}
            </select>
          </label>
          <label>
            Model
            <select key={current.id + "-models"} name="model">
              {current.models.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <label>
            Mode
            <select key={current.id + "-modes"} name="mode">
              {current.modes.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <button className="primary" disabled={blocked}>
            Create chat
          </button>
        </form>
      )}
      {page === "More" && (
        <>
          <h2>Appearance</h2>
          <select
            aria-label="Theme"
            value={theme}
            onChange={(e) => toggle(e.target.value)}
          >
            <option value="auto">System</option>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
          <h2>Desktops</h2>
          {hosts.map((h) => (
            <a key={h} href={h} referrerPolicy="no-referrer">
              {h}
            </a>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const input = new FormData(e.currentTarget);
              void attempt(async () => {
                const list = Array.from(
                  new Set([...hosts, origin(String(input.get("host")))]),
                );
                localStorage.setItem("hosts", JSON.stringify(list));
                save(list);
              });
            }}
          >
            <input
              type="url"
              name="host"
              required
              placeholder="https://desktop.tailnet.ts.net"
            />
            <button className="secondary">Save desktop</button>
          </form>
          <h2>Notifications</h2>
          {data.pushKey ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const events = new FormData(e.currentTarget)
                  .getAll("events")
                  .map(String);
                void attempt(async () => {
                  await push(data.pushKey!, events);
                  remember(events);
                  warn("Preferences saved.");
                });
              }}
            >
              {[
                "Approvals",
                "Questions",
                "Completion",
                "Failure",
                "Interruption",
              ].map((x) => (
                <label key={x}>
                  <input
                    key={preferences.join(",")}
                    defaultChecked={preferences.includes(x)}
                    type="checkbox"
                    name="events"
                    value={x}
                  />
                  {x}
                </label>
              ))}
              <button disabled={blocked}>Save notifications</button>
            </form>
          ) : (
            <p>Push unavailable on this desktop.</p>
          )}
          <button
            className="secondary"
            onClick={() =>
              attempt(async () => {
                if (!preview) {
                  if (data.pushKey)
                    await push(data.pushKey, []).catch(() => {});
                  await api("auth/logout", {});
                }
                location.replace("/");
              })
            }
          >
            {preview ? "Exit demo" : "Sign out"}
          </button>
        </>
      )}
    </main>
  );
}
