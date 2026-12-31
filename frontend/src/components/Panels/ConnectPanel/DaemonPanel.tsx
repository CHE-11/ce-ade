import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Plus, RefreshCw, Server as ServerIcon } from "lucide-react";
import { identity, type TestTransport } from "../../../../../companion/src/lib/relay";
import { connectDaemon, invitation, validServer, type Catalog, type Change, type Daemon, type History, type Invitation, type Live, type Server } from "@/lib/remote/daemon";
import { Button } from "../../Button";

const storage = "daemon.remote.v1";
const field = "min-w-0 w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500";
const message = (error: unknown) => error instanceof Error ? error.message : "Could not reach the server.";
type Saved = Server & { auto: boolean };
type Listener = (changes: Change[]) => void;
type Session = { client: Daemon; listeners: Set<Listener>; online: boolean };

function previous(development?: TestTransport): Saved | undefined {
  try {
    const row = JSON.parse(localStorage.getItem(storage) ?? "null");
    if (row && validServer(row, development)) {
      return { origin: row.origin, computer: row.computer, auto: row.auto === true };
    }
  } catch { /* A fresh invitation can replace unreadable settings. */ }
}

export function DaemonPanel({ name, development }: { name: string; development?: TestTransport }) {
  const [saved, setSaved] = useState(() => previous(development));
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [session, setSession] = useState<Session>();
  const [connecting, setConnecting] = useState(false);
  const transport = useRef<{ stop?: () => void }>({});
  const token = useRef<HTMLInputElement>(null);

  function remember(next?: Saved) {
    setSaved(next);
    try {
      if (next) localStorage.setItem(storage, JSON.stringify(next));
      else localStorage.removeItem(storage);
    } catch { setError("Could not save connection settings on this computer."); }
  }

  function disconnect(forget: boolean) {
    const old = transport.current;
    transport.current = {};
    old.stop?.();
    setSession(undefined);
    setConnecting(false);
    setStatus("");
    setError("");
    remember(saved && !forget ? { ...saved, auto: false } : undefined);
    if (forget) requestAnimationFrame(() => token.current?.focus());
  }

  async function start(server: Server | Invitation) {
    const current: { stop?: () => void } = {};
    const old = transport.current;
    transport.current = current;
    old.stop?.();
    setSession(undefined);
    setConnecting(true);
    setError("");
    setStatus("Connecting…");
    try {
      const self = await identity("daemon-controller." + server.computer.owner);
      if (current !== transport.current) return;
      const listeners = new Set<Listener>();
      const client = connectDaemon(server, self, name, {
        paired: peer => {
          if (current === transport.current) remember({ ...peer, auto: true });
        },
        status(label, online) {
          if (current !== transport.current) return;
          setStatus(label);
          if (label.startsWith("Access denied")) {
            setConnecting(false);
            setSession(undefined);
            setError("Access denied or token expired. Generate a new token on the server.");
            return;
          }
          setSession(old => online ? { client, listeners, online } : old && { ...old, online });
          if (online) setConnecting(false);
        },
        changed: changes => listeners.forEach(listener => listener(changes)),
      }, development);
      current.stop = client.start();
    } catch (e) {
      if (current !== transport.current) return;
      setConnecting(false);
      setStatus("");
      setError(message(e));
    }
  }

  useEffect(() => {
    if (saved?.auto) void start(saved);
    return () => {
      const old = transport.current;
      transport.current = {};
      old.stop?.();
    };
  }, []);

  return <section id="daemon-panel" aria-labelledby="daemon-title" className="flex min-w-0 flex-col gap-2 py-3">
    <header className="flex min-w-0 items-center gap-2">
      <ServerIcon size={16} className="shrink-0 text-zinc-400"/>
      <h2 id="daemon-title" className="min-w-0 flex-1 truncate text-[13px] font-medium text-zinc-100" title={saved?.origin}>
        {saved?.computer.name || "Remote server"}
      </h2>
      {saved && !session && !connecting && <Button id="daemon-forget" size="xs" variant="ghost" onClick={() => disconnect(true)}>Forget</Button>}
      {(session || connecting) && <Button id="daemon-disconnect" size="xs" variant="ghost" onClick={() => disconnect(false)}>
        {session ? "Disconnect" : "Cancel"}
      </Button>}
    </header>
    {status && !error && <p id="daemon-status" role="status" className="text-zinc-400">
      {status}{saved && session?.online && " · " + new URL(saved.origin).host}
    </p>}
    {!session && !connecting && (saved ? <div className="grid gap-2">
      <p className="break-all text-zinc-400">{saved.origin}</p>
      <Button id="daemon-reconnect" variant="primary" size="sm" onClick={() => void start(saved)}>Reconnect</Button>
      <Button id="daemon-replace" variant="ghost" size="sm" onClick={() => disconnect(true)}>Use a new token</Button>
    </div> : <form className="grid min-w-0 gap-2" onSubmit={e => {
      e.preventDefault();
      try {
        const invite = invitation(token.current!.value, development);
        token.current!.value = "";
        void start(invite);
      } catch (err) { setError(message(err)); token.current?.focus(); }
    }}>
      <label htmlFor="daemon-token" className="text-zinc-400">Paste a one-time token to open chats on your server.</label>
      <input ref={token} id="daemon-token" type="password" required maxLength={1200} autoComplete="off" spellCheck={false}
        placeholder="Server token" className={field}/>
      <Button id="daemon-connect" size="sm" type="submit" variant="primary">Connect to server</Button>
      <details id="daemon-help" className="text-zinc-400">
        <summary className="cursor-pointer hover:text-zinc-100">How to get a token</summary>
        <p className="mt-1">On the server, run <code>node scripts/ce-ade-daemon.mjs id</code> and register that public ID with your Companion relay once.</p>
        <p className="mt-1">Start the daemon with your relay and project folder.</p>
        <code className="my-1 block select-text break-all text-zinc-200">node scripts/ce-ade-daemon.mjs serve --relay https://relay.example.org --project /path/to/project</code>
        <p>When the server is ready, run this in another terminal.</p>
        <code className="my-1 block select-text break-all text-zinc-200">node scripts/ce-ade-daemon.mjs token</code>
        <p>The token expires after five minutes. Only paste a token from a server you trust.</p>
      </details>
    </form>)}
    {error && <p role="alert" id="daemon-error" className="text-red-400">{error}</p>}
    {session && <Chats session={session}/>}
  </section>;
}

function Chats({ session }: { session: Session }) {
  const { client, listeners, online } = session;
  const [catalog, setCatalog] = useState<Catalog>();
  const [selected, setSelected] = useState("");
  const [project, setProject] = useState(0);
  const [provider, setProvider] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [offset, setOffset] = useState(0);
  const [revision, reload] = useState(0);
  const drafts = useRef(new Map<string, string>());
  const refresh = () => reload(n => n + 1);
  useEffect(() => {
    if (!online) return;
    let current = true;
    setLoading(true);
    client.call("list", { offset }).then(result => {
      if (!current) return;
      setCatalog(result);
      setError("");
      if (offset && !result.chats.length) setOffset(0);
    }, err => { if (current) setError(message(err)); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [client, online, offset, revision]);
  useEffect(() => {
    const listener: Listener = updates => {
      if (updates.some(update => update.list)) refresh();
    };
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [listeners]);

  const agent = provider || catalog?.providers[0] || "";
  async function create() {
    setCreating(true);
    try {
      const { chat } = await client.call("create", { project, provider: agent });
      setSelected(chat);
      setOffset(0);
      refresh();
    } catch (e) { setError(message(e)); }
    finally { setCreating(false); }
  }
  if (selected) return <Conversation key={selected} session={session} chat={selected} drafts={drafts.current}
    title={catalog?.chats.find(row => row.id === selected)?.title ?? "Server chat"}
    back={() => {
      setSelected("");
      refresh();
      requestAnimationFrame(() => (document.getElementById("daemon-open-" + selected) ?? document.getElementById("daemon-new"))?.focus());
    }}/>;
  return <div id="daemon-chats" className="grid min-w-0 gap-2">
    <div className="flex items-center justify-between">
      <h3 className="font-medium">Server chats</h3>
      <Button id="daemon-refresh" size="xs" variant="ghost" disabled={!online || loading} title="Refresh chats" aria-label="Refresh chats" onClick={refresh}><RefreshCw size={14}/></Button>
    </div>
    {loading && !catalog && <p role="status">Loading chats…</p>}
    {error && <p role="alert" className="text-red-400">{error}</p>}
    {catalog && <>
      <select id="daemon-project" aria-label="Server project" className={field} value={project} title={catalog.projects[project]} onChange={e => setProject(Number(e.target.value))}>
        {catalog.projects.map((path, i) => <option key={path} value={i}>{path}</option>)}
      </select>
      <div className="flex min-w-0 items-center gap-2">
        <select id="daemon-agent" aria-label="Server agent" className={field} value={agent} disabled={!agent} onChange={e => setProvider(e.target.value)}>
          {catalog.providers.map(id => <option key={id}>{id}</option>)}
        </select>
        <Button id="daemon-new" className="shrink-0" variant="primary" size="sm" onClick={create} disabled={!online || creating || !agent}>
          <Plus size={14}/>{creating ? "Creating…" : "New chat"}
        </Button>
      </div>
      <p className="text-zinc-400">{agent ? (catalog.edit ? "Project edits enabled" : "Read-only project access") : "Install an agent CLI on the server to start a chat."}</p>
      <div className="min-w-0 border-t border-zinc-800 pt-1">
        {!catalog.count && <p className="py-2 text-zinc-400">No shared chats yet.</p>}
        {catalog.chats.map(row => <button type="button" key={row.id} id={"daemon-open-" + row.id} onClick={() => setSelected(row.id)}
          disabled={!online} className="block w-full min-w-0 rounded px-1 py-2 text-left hover:bg-zinc-800 disabled:opacity-50" title={catalog.projects[row.project]}>
          <span className="line-clamp-2 font-medium">{row.title}</span>
          <span className="block truncate text-zinc-400">{row.waiting ? "Needs you · " : row.running ? "Running · " : ""}{row.provider} · {catalog.projects[row.project]?.split(/[\\/]/).at(-1)}</span>
        </button>)}
        {catalog.count > 100 && <div className="flex justify-between gap-1">
          <Button id="daemon-previous" size="xs" disabled={!offset} onClick={() => setOffset(offset - 100)}>Previous</Button>
          <Button id="daemon-next" size="xs" disabled={offset + 100 >= catalog.count} onClick={() => setOffset(offset + 100)}>Next</Button>
        </div>}
      </div>
    </>}
  </div>;
}

function Conversation({ session, chat, title, back, drafts }: {
  session: Session; chat: string; title: string; back: () => void; drafts: Map<string, string>;
}) {
  const { client, listeners, online } = session;
  const [history, setHistory] = useState<History>();
  const [live, setLive] = useState<Live>();
  const [draft, setDraft] = useState(drafts.get(chat) ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const transcript = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const node = transcript.current;
    if (node && pinned.current) node.scrollTop = node.scrollHeight;
  }, [history, live]);

  // Coalesce notifications while a read is in flight. A slow link must still
  // make progress, and a reconnect must start from the server's saved turn.
  useEffect(() => {
    if (!online) return;
    let current = true, reading = false, dirty = true, readHistory = true;
    let turn: string | null = null, offset = 0;
    async function drain() {
      if (reading || !current) return;
      reading = true;
      try {
        while (current && dirty) {
          dirty = false;
          if (readHistory) {
            readHistory = false;
            const page = await client.call("read", { chat });
            if (!current) return;
            setHistory(page);
            turn = page.turn;
            offset = 0;
            setLive(undefined);
          }
          if (!turn) continue;
          const part = await client.call("live", { chat, turn, offset });
          if (!current) return;
          if (!part) { dirty = readHistory = true; continue; }
          const append = offset > 0;
          setLive(old => append && old?.turn === part.turn ? { ...part, prompt: old.prompt, text: old.text + part.text } : part);
          offset = part.offset;
          dirty ||= part.more;
        }
      } catch (e) { if (current) setError(message(e)); }
      finally { reading = false; }
    }
    const listener: Listener = changes => {
      const update = changes.find(item => item.changed === chat);
      if (!update) return;
      dirty = true;
      readHistory ||= update.history || !turn;
      void drain();
    };
    listeners.add(listener);
    void drain();
    return () => { current = false; listeners.delete(listener); };
  }, [client, chat, listeners, online, revision]);

  async function perform(action: () => Promise<unknown>) {
    if (busy || !online) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  const running = history?.turn;
  function submit() {
    if (!draft.trim() || !history || running) return;
    void perform(async () => {
      await client.call("send", { chat, text: draft, turn: crypto.randomUUID() });
      if (drafts.get(chat) === draft) {
        drafts.delete(chat);
        setDraft("");
      }
      pinned.current = true;
      refresh(n => n + 1);
      input.current?.focus();
    });
  }
  function older() {
    if (!history?.before) return;
    void perform(async () => {
      const page = await client.call("read", { chat, before: history.before });
      const node = transcript.current;
      const height = node?.scrollHeight ?? 0;
      pinned.current = false;
      setHistory(old => old?.before === history.before ? { ...old, history: [...page.history, ...old.history], before: page.before } : old);
      requestAnimationFrame(() => { if (node) node.scrollTop += node.scrollHeight - height; });
    });
  }
  return <div id="daemon-conversation" className="flex min-w-0 flex-col gap-2">
    <header className="flex min-w-0 items-center gap-1">
      <Button id="daemon-back" size="xs" variant="ghost" aria-label="Back to server chats" title="Back to server chats" onClick={back}><ArrowLeft size={14}/></Button>
      <h3 className="truncate font-medium" title={title}>{title}</h3>
    </header>
    {error && <div role="alert" className="text-red-400">{error} <Button id="daemon-reload" size="xs" disabled={!online} onClick={() => { setError(""); refresh(n => n + 1); }}>Reload</Button></div>}
    <div ref={transcript} tabIndex={0} role="region" aria-label="Server conversation" id="daemon-transcript"
      className="max-h-[52vh] min-h-24 space-y-3 overflow-y-auto whitespace-pre-wrap border-y border-zinc-800 py-2 text-[13px] leading-5 focus-visible:outline-sky-500"
      onScroll={e => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32; }}>
      {!history ? <p>Loading messages…</p> : <>
        {!!history.before && <Button id="daemon-older" size="xs" disabled={busy || !online} onClick={older}>Earlier messages</Button>}
        {!history.history.length && !running && <p className="text-zinc-400">Send a message to start this chat.</p>}
        {history.history.map(({ user, text }, index) => <div key={index}>
          <div className="text-xs font-medium text-zinc-400">{user ? "You" : "Agent"}</div>{text}
        </div>)}
        {live && <>
          <div><div className="text-xs font-medium text-zinc-400">You</div>{live.prompt}</div>
          <div><div className="text-xs font-medium text-zinc-400">Agent</div>{live.text}</div>
        </>}
      </>}
    </div>
    {running ? <div className="flex items-center justify-between gap-2">
      <span role="status" className="truncate text-zinc-400">{live?.requests.length ? "Waiting for you" : live?.tool || "Working…"}</span>
      <Button id="daemon-stop" size="xs" disabled={!online || busy} onClick={() => perform(() => client.call("cancel", { chat, turn: running }))}>Stop</Button>
    </div> : history?.outcome && history.outcome.status !== "done" && <p role="status" className="text-zinc-400">
      {history.outcome.message || (history.outcome.status === "cancelled" ? "Stopped" : "Turn ended · " + history.outcome.status)}
    </p>}
    {live?.requests.map((decision, index) => {
      const args = { chat, turn: live.turn, request: decision.id };
      const id = "daemon-decision-" + index;
      if (decision.kind === "permission") return <div key={decision.id} id={id} className="grid min-w-0 gap-2">
        <p className="font-medium">{decision.title}</p>
        {decision.preview && <pre className="max-h-36 overflow-auto whitespace-pre-wrap text-xs">{decision.preview}</pre>}
        {!decision.canAllow && <p className="text-zinc-400">This action needs approval on the server desktop.</p>}
        <div className="flex gap-2">{(["once", "deny"] as const).map(choice =>
          <Button key={choice} id={id + "-" + choice} size="sm" disabled={busy || !online || (choice === "once" && !decision.canAllow)}
            onClick={() => perform(() => client.call("permission", { ...args, choice }))}>{choice === "once" ? "Allow once" : "Deny"}</Button>)}</div>
      </div>;
      return <form key={decision.id} id={id} className="grid min-w-0 gap-2" onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const answers = decision.questions.map((_, i) => data.getAll(String(i)).filter(Boolean).join(", ") || null);
        void perform(() => client.call("question", { ...args, answers }));
      }}>
        {decision.questions.map((q, i) => <fieldset key={i} className="grid min-w-0 gap-1">
          <legend className="mb-1 font-medium">{q.question}</legend>
          {q.options?.map((option, j) => <label key={j} className="flex items-start gap-2">
            <input name={String(i)} type={q.multiSelect ? "checkbox" : "radio"} value={option} className="mt-0.5"/>{option}
          </label>)}
          <input id={id + "-answer-" + i} name={String(i)} aria-label={"Answer to " + q.question} placeholder="Your answer" className={field}/>
        </fieldset>)}
        <Button id={id + "-submit"} size="sm" type="submit" disabled={busy || !online}>Send answers</Button>
      </form>;
    })}
    <textarea ref={input} id="daemon-message" rows={3} aria-label="Message server agent" placeholder="Message the agent…" className={field}
      value={draft} onChange={e => { drafts.set(chat, e.target.value); setDraft(e.target.value); }}
      onKeyDown={e => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
      }}/>
    <div className="flex items-center justify-between gap-2">
      <span className="text-zinc-400">Shift+Enter for a new line</span>
      <Button id="daemon-send" size="sm" variant="primary" disabled={!online || busy || !history || !!running || !draft.trim()} onClick={submit}>Send</Button>
    </div>
  </div>;
}
