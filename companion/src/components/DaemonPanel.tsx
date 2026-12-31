import { useContext, useEffect, useRef, useState } from "react";
import { ArrowLeft, Plus, RefreshCw, Server as ServerIcon } from "lucide-react";
import { identity, type TestTransport } from "../lib/relay";
import { connectDaemon, invitation, type Catalog, type Change, type Session, type History, type Invitation, type Live, type Server } from "../lib/daemon";
import { HostOptions, useWorkspaceHosts, type HostSelection } from "./WorkspaceHosts";
import { WorkspaceInbox } from "./WorkspaceInbox";
import type { SavedHost } from "../lib/workspace-hosts";
import { WorkspaceFiles, WorkspaceUI } from "./WorkspaceFiles";
import { HostRuns } from "./HostRuns";
import type { HostMode, Recovery } from "../lib/daemon";
import { linkPush, pushSettings, setPush, unlinkPush } from "../lib/push";

const field = "min-w-0 w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500";
const message = (error: unknown) => error instanceof Error ? error.message : "Could not reach the server.";
type Listener = (changes: Change[]) => void;
type Notice = { owner: string; chat: string };
type Props = { name: string; development?: TestTransport; initialToken?: string; notice?: Notice };

export function DaemonPanel({ selection, ...props }: Props & { selection?: HostSelection }) {
  if (selection) return <HostView {...props} selection={selection}/>;
  return <HostSwitcher {...props}/>;
}

function HostSwitcher(props: Props) {
  const { mobile } = useContext(WorkspaceUI);
  const selection = useWorkspaceHosts(mobile, props.development, !!props.initialToken);
  useEffect(() => {
    if (props.notice) selection.select(props.notice.owner);
  }, [props.notice]);
  return <>
    {!!selection.hosts.length && <select id="daemon-host" aria-label="Workspace host" className={field}
      value={selection.saved?.computer.owner ?? "add"} onFocus={selection.refresh}
      onChange={e => selection.select(e.target.value)}>
      <HostOptions selection={selection} prefix="daemon-host-"/>
    </select>}
    <HostView {...props} selection={selection}/>
  </>;
}

function HostView({ selection, ...props }: Props & { selection: HostSelection }) {
  const [target, setTarget] = useState(props.notice);
  useEffect(() => setTarget(props.notice), [props.notice]);
  return <HostConnection key={selection.generation} {...props} selection={selection} notice={target}
    jump={(owner, chat) => { setTarget({ owner, chat }); selection.select(owner); }}/>;
}

function HostConnection({ name, development, selection, initialToken, notice, jump }: Props & {
  selection: HostSelection; jump: (owner: string, chat: string) => void;
}) {
  const { Button, mobile } = useContext(WorkspaceUI);
  const { saved } = selection;
  const [status, setStatus] = useState("");
  const [recovery, setRecovery] = useState<Recovery[]>([]);
  const [error, setError] = useState(initialToken === "invalid" ? "Invalid invitation. Scan again or paste the token." : "");
  const [session, setSession] = useState<Session>();
  const [connecting, setConnecting] = useState(false);
  const transport = useRef<{ stop?: () => void }>({});
  const token = useRef<HTMLInputElement>(null);

  function remember(next?: SavedHost) {
    try { selection.remember(next); }
    catch { setError("Could not save connection settings on this device."); }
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
    setRecovery([]);
    setError("");
    setStatus("Connecting…");
    try {
      if (mobile && !development?.loopback && server.origin !== location.origin) throw Error("Open Companion on the host’s relay to use this invitation.");
      const self = await identity((mobile ? "daemon-phone." : "daemon-controller.") + server.computer.owner);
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
        recovery: rows => { if (current === transport.current) setRecovery(rows); },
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
    else if (!saved && selection.generation) token.current?.focus();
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
      <Button id="daemon-replace" variant="ghost" size="sm" onClick={() => selection.select("add")}>Use a new token</Button>
    </div> : <form className="grid min-w-0 gap-2" onSubmit={e => {
      e.preventDefault();
      try {
        const invite = invitation(token.current!.value, development);
        token.current!.value = "";
        void start(invite);
      } catch (err) { setError(message(err)); token.current?.focus(); }
    }}>
      <label id="daemon-token-label" htmlFor="daemon-token" className="text-zinc-400">
        {initialToken?.startsWith("ce-ade-v1.") && !selection.generation
          ? "Invitation received. Confirm you trust this computer before connecting."
          : "Paste a one-time token to open shared workspaces."}
      </label>
      <input id="daemon-token" ref={token} type="password" required maxLength={1200} autoComplete="off" spellCheck={false}
        defaultValue={initialToken !== "invalid" && !selection.generation ? initialToken : ""}
        placeholder="Server token" className={field}/>
      <Button id="daemon-connect" size="sm" type="submit" variant="primary">Connect to server</Button>
      <details id="daemon-help" className="text-zinc-400">
        <summary className="cursor-pointer hover:text-zinc-100">How to get a token</summary>
        <p id="daemon-managed-help" className="mt-1">On the host, open Connect → Host workspaces on this computer. Start hosting, choose a project and device permissions, then create a one-time invitation.</p>
        <p id="daemon-cli-help" className="mt-1">For a separate CLI host, install ce-ade and Node.js 24. Run <code>ce-ade daemon id</code> and register that public ID with your Companion relay once.</p>
        <p className="mt-1">In the project folder, start the daemon with your relay address.</p>
        <code className="my-1 block select-text break-all text-zinc-200">ce-ade daemon serve --relay https://relay.example.org --project .</code>
        <p>When the server is ready, run this in another terminal.</p>
        <code className="my-1 block select-text break-all text-zinc-200">ce-ade daemon token --allow agents</code>
        <p>Add --allow approve to answer permission requests. A token without grants only lists workspaces.</p>
        <p>The token expires after five minutes. Only paste a token from a server you trust.</p>
      </details>
    </form>)}
    {error && <p role="alert" id="daemon-error" className="text-red-400">{error}</p>}
    {session && recovery.map(({ operation, action, status }) => {
      const waiting = status === "pending" || status === "checking";
      const unknown = status === "interrupted" || status === "missing" || status === "unavailable";
      return <div id={"daemon-recovery-" + operation} key={operation} className="grid min-w-0 gap-1 border-y border-zinc-700 py-2">
        <p id={"daemon-outcome-" + operation} role="status" className="break-words">
          Previous {action} request · {status}
          {unknown && ". Check the host workspace before trying again."}
        </p>
        <div id={"daemon-recovery-actions-" + operation} className="flex flex-wrap gap-1">
          {(waiting || unknown) && <Button id={"daemon-recheck-" + operation} size="xs" variant="secondary"
            disabled={!session.online} onClick={() => void session.client.reconcile()}>Check again</Button>}
          {!waiting && <Button id={"daemon-ack-" + operation} size="xs" variant="ghost"
            onClick={() => setError(session.client.acknowledge(operation) ? "" : "Enable device storage to dismiss this request.")}>
            {unknown ? "I reviewed the workspace" : "Dismiss"}
          </Button>}
        </div>
      </div>;
    })}
    {session && saved && <WorkspaceInbox owner={saved.computer.owner} hosts={selection.hosts} current={session}
      name={name} development={development} open={jump}/>}
    {session && saved && <Chats key={saved.computer.owner} host={saved.computer.owner} session={session} notice={notice}
      drafts={selection.drafts(saved.computer.owner)}/>}
  </section>;
}

function WorkspaceAlerts({ host, session, publicKey }: { host: string; session: Session; publicKey: string }) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { client, online } = session;
  useEffect(() => {
    if (!online) return;
    const refresh = () => setEnabled(pushSettings(host).enabled);
    window.addEventListener("push-settings", refresh);
    linkPush(host, publicKey, async subscription => { await client.call("notifications", { subscription }); });
    return () => {
      window.removeEventListener("push-settings", refresh);
      unlinkPush(host);
    };
  }, [host, publicKey, client, online]);
  return <div id="workspace-notifications">
    <label id="workspace-alerts-label">
      <input id="workspace-alerts" type="checkbox" checked={enabled} disabled={busy || !online}
        onChange={event => {
          setBusy(true);
          setError("");
          void setPush(host, event.target.checked).catch(err => setError(message(err))).finally(() => setBusy(false));
        }}/> Notify me about questions, approvals and finished chats
    </label>
    {error && <p id="workspace-notice-error" role="alert">{error}</p>}
  </div>;
}

function Chats({ host, session, drafts, notice }: { host: string; session: Session; drafts: Map<string, string>; notice?: Notice }) {
  const { Button, wide, mobile } = useContext(WorkspaceUI);
  const { client, listeners, online } = session;
  const [catalog, setCatalog] = useState<Catalog>();
  const [selected, setSelected] = useState("");
  useEffect(() => {
    if (notice?.owner === host) { setSelected(notice.chat); setView("chats"); }
  }, [host, notice]);
  const [workspace, setWorkspace] = useState("");
  const [view, setView] = useState<"chats" | "files" | "changes" | "runs">("chats");
  const [visited, setVisited] = useState<string[]>([]);
  const listed = catalog?.chats.find(row => row.id === selected);
  // A turn can move a chat off the page being viewed. Only retain its stable
  // workspace ID. Visible project indices can change after a worktree retires.
  const [prior, setPrior] = useState<typeof listed>();
  useEffect(() => { if (listed || !selected) setPrior(listed); }, [listed, selected]);
  const current = listed ?? (prior?.id === selected && prior.workspace ? prior : undefined);
  const active = current?.workspace
    ? catalog?.workspaces?.find(item => item.id === current.workspace)
    : listed && catalog?.workspaces?.[listed.project];
  const displayed = selected ? active?.id : workspace;
  const project = catalog?.workspaces
    ? !selected && !displayed && catalog.workspaces.length ? 0 : catalog.workspaces.findIndex(s => s.id === displayed)
    : Number(workspace || 0);
  const space = catalog?.workspaces?.[project];
  function browse(next: typeof view) {
    if (space && (next === "files" || next === "changes")) setVisited(old => old.includes(space.id) ? old : [...old, space.id]);
    setView(next);
  }
  const [provider, setProvider] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [offset, setOffset] = useState(0);
  const [revision, reload] = useState(0);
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
      const { chat } = await client.call("create", { project, workspace: space?.id, provider: agent });
      setSelected(chat);
      setOffset(0);
      refresh();
    } catch (e) { setError(message(e)); }
    finally { setCreating(false); }
  }
  const files = catalog?.files === "read" || catalog?.files === "write";
  const execution = catalog?.execution;
  const canRun = !!(execution?.terminal || execution?.tasks.length);
  const split = !!(wide && space && (files || canRun));
  const tool = !space || (view === "changes" && !space.git) ? "chats"
    : split && view === "chats" ? (files ? "files" : "runs") : view;
  const fileView = (split || !selected) && (tool === "files" || tool === "changes") && files;
  const activeId = space?.id;
  useEffect(() => {
    if (activeId && fileView) setVisited(old => old.includes(activeId) ? old : [...old, activeId]);
  }, [activeId, fileView]);
  useEffect(() => {
    if (!wide) return;
    function shortcut(event: KeyboardEvent) {
      if (event.isComposing || event.defaultPrevented || !(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "p" && files && activeId) {
        event.preventDefault();
        browse("files");
        requestAnimationFrame(() => {
          const root = document.getElementById("workspace-" + activeId);
          root?.querySelector<HTMLButtonElement>('button[id$="-browse"]')?.click();
          requestAnimationFrame(() => root?.querySelector<HTMLInputElement>('input[id$="-query"]')?.focus());
        });
      } else if (key === "1" || key === "2") {
        event.preventDefault();
        document.getElementById(key === "1" ? "daemon-project" : selected ? "daemon-message" : "daemon-agent")?.focus();
      }
    }
    document.addEventListener("keydown", shortcut, true);
    return () => document.removeEventListener("keydown", shortcut, true);
  }, [wide, activeId, selected, files]);
  return <div id="daemon-workspace" className={split ? "grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(18rem,34%)] items-start gap-x-4 gap-y-2" : "flex min-w-0 flex-col gap-2"}>
    {visited.filter(id => files && catalog?.workspaces?.some(row => row.id === id)).map(id => <div id={"workspace-" + id} key={id} hidden={!fileView || space?.id !== id}
      className={split ? "col-start-1 row-start-2 min-w-0" : "min-w-0 order-last"}>
      <WorkspaceFiles host={host} session={session} workspace={id}
        conditional={catalog?.refreshFile}
        outline={catalog?.outline} language={catalog?.language}
        writable={catalog?.workspaces?.find(row => row.id === id)?.writable ?? (catalog?.files === "write")}
        review={space?.id === id && space.managed && !!catalog?.git && Object.values(catalog.git).some(Boolean)}
        visible={space?.id === id && fileView} changes={tool === "changes"}/>
    </div>)}
    {selected && <div id="daemon-selected" className={split ? "col-start-2 row-start-2 min-w-0 border-l border-zinc-800 pl-4" : "min-w-0"}>
    <Conversation key={selected} session={session} chat={selected} drafts={drafts} approve={catalog?.approve !== false}
    workspace={files ? active?.id : undefined}
    models={current && catalog?.models?.[current.provider]}
    modes={!!catalog?.modes} build={!!(catalog?.edit && active && (active.managed || !active.git))}
    title={[active?.name, current?.title ?? "Server chat"].filter(Boolean).join(" · ")}
    back={() => {
      if (active) setWorkspace(active.id);
      setSelected("");
      refresh();
      requestAnimationFrame(() => (document.getElementById("daemon-open-" + selected) ?? document.getElementById("daemon-new"))?.focus());
    }}/></div>}
    {(!selected || split) && <div id="daemon-chats" className={split ? "contents" : "grid min-w-0 gap-2"}>
    <div id="daemon-navigation" className={split ? "col-span-2 row-start-1 flex min-w-0 items-center gap-3 border-b border-zinc-800 pb-2" : "grid min-w-0 gap-2"}>
    <div className="flex items-center justify-between">
      <h3 id="daemon-workspace-title" className="font-medium">{space ? "Workspace" : "Server chats"}</h3>
      <Button id="daemon-refresh" size="xs" variant="ghost" disabled={!online || loading} title="Refresh chats" aria-label="Refresh chats" onClick={refresh}><RefreshCw size={14}/></Button>
    </div>
    {loading && !catalog && <p role="status">Loading chats…</p>}
    {error && <p role="alert" className="text-red-400">{error}</p>}
    {catalog && <>
      <select id="daemon-project" aria-label="Host project and workspace" className={field} value={space?.id ?? project}
        title={catalog.projects[project]} disabled={creating || !!(selected && !active)}
        onChange={e => { setSelected(""); setWorkspace(e.target.value); setOffset(0); browse("chats"); }}>
        {project === -1 && <option id="daemon-workspace-unavailable" value={-1} disabled>Workspace unavailable · select another</option>}
        {catalog.projects.map((path, i) => {
          const row = catalog.workspaces?.[i];
          return <option id={"daemon-workspace-" + i} key={row?.id ?? path} value={row?.id ?? i}>
            {row ? catalog.projects[row.main]?.split(/[\\/]/).at(-1) + " / " + row.name : path}
          </option>;
        })}
      </select>
      {(files || canRun) && space && <div id="workspace-views" className="flex shrink-0 flex-wrap gap-1">
        {(["chats","files","changes","runs"] as const).map(tab => (tab === "chats" ? !split : tab === "runs" ? canRun : files && (tab !== "changes" || space.git)) &&
          <Button id={"daemon-" + tab + "-tab"} key={tab} size="sm" aria-pressed={tool === tab}
            variant={tool === tab ? "secondary" : "ghost"} onClick={() => browse(tab)}>
            {tab === "chats" ? "Chats" : tab === "files" ? "Files" : tab === "runs" ? "Runs" : "Changes"}
          </Button>)}
      </div>}
    </>}
    </div>
    {catalog && tool === "runs" && space && canRun && <div id="daemon-run-pane" className="col-start-1 row-start-2 min-w-0">
      <HostRuns key={space.id} session={session} workspace={space.id} terminal={!!execution?.terminal}/>
    </div>}
    {catalog && !selected && (split || view === "chats") && <div id="daemon-agent-sidebar"
      className={split ? "col-start-2 row-start-2 grid min-w-0 gap-2 border-l border-zinc-800 pl-4" : "grid min-w-0 gap-2"}>
      {catalog.agents === false && <p id="daemon-view-access" className="text-zinc-400">
        {files || canRun ? "Agent chats are unavailable on this device." : "View only. Ask the host owner for a new token to access files or agents."}
      </p>}
      {catalog.agents !== false && <>
      {mobile && catalog.pushKey && typeof Notification !== "undefined" && "serviceWorker" in navigator && "PushManager" in window &&
        <WorkspaceAlerts host={host} session={session} publicKey={catalog.pushKey}/>}
      <div className="flex min-w-0 items-center gap-2">
        <select id="daemon-agent" aria-label="Server agent" className={field} value={agent} disabled={!agent} onChange={e => setProvider(e.target.value)}>
          {catalog.providers.map(id => <option key={id}>{id}</option>)}
        </select>
        <Button id="daemon-new" className="shrink-0" variant="primary" size="sm" onClick={create} disabled={!online || creating || !agent || project < 0}>
          <Plus size={14}/>{creating ? "Creating…" : "New chat"}
        </Button>
      </div>
      <p id="daemon-access" className="text-zinc-400">{!agent ? "Install an agent CLI on the server to start a chat."
        : !catalog.edit ? "Read-only project access" : space?.git && !space.managed ? "New chats use a separate worktree on the host."
        : space?.managed ? "Edits stay in this host worktree." : "Edits affect this folder directly. Review each request."}</p>
      <div className="min-w-0 border-t border-zinc-800 pt-1">
        {!catalog.count && <p className="py-2 text-zinc-400">No shared chats yet.</p>}
        {catalog.chats.filter(row => !space || row.workspace === space.id || row.waiting).map(row => <button id={"daemon-open-" + row.id} type="button" key={row.id} onClick={() => setSelected(row.id)}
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
    </div>}
  </div>}
  </div>;
}

function Conversation({ session, chat, title, back, drafts, approve, modes, build, workspace, models }: {
  models?: string[];
  workspace?: string;
  modes: boolean; build: boolean;
  session: Session; chat: string; title: string; back: () => void; drafts: Map<string, string>; approve: boolean;
}) {
  const { Button, mobile } = useContext(WorkspaceUI);
  const { client, listeners, online } = session;
  const [history, setHistory] = useState<History>();
  const [live, setLive] = useState<Live>();
  const [draft, setDraft] = useState(drafts.get(chat) ?? "");
  const [mode, setMode] = useState<HostMode>("agent");
  const [model, setModel] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const transcript = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const [mention, setMention] = useState<{ query: string; start: number; end: number }>();
  const [choices, setChoices] = useState<string[]>([]);
  const [choice, setChoice] = useState(0);
  useEffect(() => {
    setChoices([]);
    setChoice(0);
    if (!mention || !workspace || !online) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void client.call("search", { workspace, query: mention.query, content: false }).then(result => {
        if (active) setChoices(result.matches.slice(0, 6).map(entry => entry.path));
      }).catch(() => { if (active) setChoices([]); });
    }, 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [client, mention, online, workspace]);
  function write(text: string) {
    drafts.set(chat, text);
    setDraft(text);
    setMention(undefined);
    setChoices([]);
  }
  function insert(path: string) {
    if (!mention) return;
    // Insert only a quoted host-relative reference. No file is opened or attached.
    const prefix = draft.slice(0, mention.start) + "@" + JSON.stringify(path) + " ";
    write(prefix + draft.slice(mention.end));
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(prefix.length, prefix.length);
    });
  }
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
            // Queue updates leave the current response and earlier pages intact.
            setHistory(old => old?.turn && old.turn === page.turn ? { ...old, queue: page.queue } : page);
            if (!turn || turn !== page.turn) {
              turn = page.turn;
              offset = 0;
              setLive(old => old?.turn === turn ? old : undefined);
            }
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
      const update = changes.find(item => item.reset || item.changed === chat);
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
  const queue = history?.queue;
  const queueing = !!running && !!queue;
  const full = (queue?.length ?? 0) >= 20;
  const canSubmit = online && !busy && !!history && !!draft.trim() &&
    (queueing ? !full : !running && !queue?.length);
  function submit() {
    if (!canSubmit) return;
    setMention(undefined);
    void perform(async () => {
      await client.call("send", { chat, text: draft, turn: crypto.randomUUID(), ...(modes && { mode }),
        ...(queueing && { queue: true }),
        ...(model && models?.includes(model) && { model }) });
      if (mode === "build") setMode("agent");
      if (drafts.get(chat) === draft) {
        drafts.delete(chat);
        setDraft("");
      }
      if (!queueing) pinned.current = true;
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
      <Button id="daemon-stop" size="xs" disabled={!online || busy} onClick={() => perform(() => client.call("cancel", { chat, turn: running }))}>
        {queue?.length ? "Stop and clear queue" : "Stop"}
      </Button>
    </div> : history?.outcome && history.outcome.status !== "done" && <p role="status" className="text-zinc-400">
      {history.outcome.message || (history.outcome.status === "cancelled" ? "Stopped" : "Turn ended · " + history.outcome.status)}
    </p>}
    {live?.requests.map((decision, index) => {
      const args = { chat, turn: live.turn, request: decision.id };
      const id = "daemon-decision-" + index;
      if (decision.kind === "permission" && !approve) return <p id={id} key={decision.id} role="status">
        Waiting for a decision on a device with approval access.
      </p>;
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
    {!!queue?.length && <details id="daemon-queue" open={queue[0].failed}>
      <summary className="cursor-pointer py-2 font-medium">
        {queue.length} queued {queue.length === 1 ? "message" : "messages"}{full && " · Queue full"}
      </summary>
      <ol className="max-h-40 overflow-y-auto">
        {queue.map(({ turn, text, failed }) => <li key={turn} className="flex items-center gap-2 py-1">
          <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
            {failed && <p role="alert">Delivery uncertain. Check the chat, then remove this message to continue.</p>}
            {text}
          </div>
          <Button id={"daemon-remove-" + turn} size="sm" aria-label={"Remove queued message: " + text}
            disabled={busy || !online} onClick={() => perform(async () => {
              await client.call("cancel", { chat, turn, queued: true });
              refresh(n => n + 1);
            })}>Remove</Button>
        </li>)}
      </ol>
    </details>}
    {!!models?.length && <select id="daemon-model" className={field} aria-label="Model on host"
      disabled={(!queueing && !!running) || busy} value={models.includes(model) ? model : ""} onChange={e => setModel(e.target.value)}>
      <option id="daemon-model-default" value="">Host default model</option>
      {models.map((name, i) => <option id={"daemon-model-" + i} key={i} value={name}>{name}</option>)}
    </select>}
    {modes && <select id="daemon-mode" className={field} aria-label="Host agent mode" value={mode}
      disabled={(!queueing && !!running) || busy} onChange={e => {
        const next = e.target.value as HostMode;
        setMode(next);
        input.current?.focus();
      }}>
      <option id="daemon-mode-agent" value="agent">Agent · host permissions</option>
      <option id="daemon-mode-ask" value="ask">Ask · read only</option>
      <option id="daemon-mode-plan" value="plan">Plan · read only</option>
      {build && <option id="daemon-mode-build" value="build">Build · implement reviewed plan</option>}
    </select>}
    <textarea id="daemon-message" ref={input} rows={3} aria-label="Message server agent"
      aria-autocomplete={workspace ? "list" : undefined}
      aria-controls={choices.length ? "daemon-mentions" : undefined}
      aria-activedescendant={choices.length ? "daemon-mention-" + choice : undefined}
      placeholder={mode === "build" ? "Describe which parts of the plan to build…" : "Message the agent…"} className={field}
      value={draft} onChange={e => {
        const { value, selectionStart: end } = e.currentTarget;
        write(value);
        const query = /(?:^|\s)@([^@\s]{1,128})$/u.exec(value.slice(0, end))?.[1];
        // A new chat can accept input before its workspace arrives in the
        // catalog. Keep the query and let the effect wait for that exact ID.
        if (query) setMention({ query, start: end - query.length - 1, end });
      }}
      onClick={() => setMention(undefined)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (mention && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setMention(undefined); return; }
        if (mention && choices.length && !e.shiftKey) {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setChoice(i => (i + (e.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length);
            return;
          }
          if (e.key === "Enter") { e.preventDefault(); insert(choices[choice]); return; }
        }
        if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) setMention(undefined);
        if (!mobile && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
      }}/>
    {mention && choices.length > 0 && <div id="daemon-mentions" role="listbox" aria-label="Files on host" className="grid min-w-0 gap-1">
      {choices.map((path, i) => <button id={"daemon-mention-" + i} type="button" role="option"
        key={path} aria-selected={choice === i} title={path} onClick={() => insert(path)}
        className="truncate rounded px-2 py-1 text-left hover:bg-zinc-800 aria-selected:bg-zinc-700 focus-visible:outline-sky-500">{path}</button>)}
    </div>}
    <div className="flex items-center justify-between gap-2">
      <span id="daemon-key-hint" className="text-zinc-400">{workspace && "@file on host  "}{!mobile && "Shift+Enter for a new line"}</span>
      <Button id="daemon-send" size="sm" variant="primary" disabled={!canSubmit} onClick={submit}>
        {queueing ? "Queue" : mode === "build" ? "Build on host" : "Send"}
      </Button>
    </div>
  </div>;
}
