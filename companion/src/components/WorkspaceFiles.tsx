import { createContext, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type ComponentType } from "react";
import type { Change, Entry, Session } from "../lib/daemon";
import { refreshBuffer, workspaceDrafts, type FileBuffer } from "../lib/workspace-drafts";
import { HostReview } from "./HostReview";
import { formattedDraft, type Inspection } from "../lib/host-format";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  id: string; size?: "xs" | "sm"; variant?: "primary" | "secondary" | "ghost";
};
export type EditorProps = {
  reveal?: { line: number };
  id: string; host: string; workspace: string; path: string; value: string;
  writable: boolean; change: (next: string) => void; save: () => void;
  /** Take the height of the surrounding panel. */
  fill?: boolean;
};
/** Lets the desktop show open files as editor tabs and browse them in its own Explorer. */
export type FilesHandle = {
  open: (path: string, options?: { preview?: boolean; line?: number }) => void;
  select: (path: string) => void;
  close: (path: string) => void;
  moved: (from: string, to: string) => void;
  removed: (path: string) => void;
  dirty: (path: string) => boolean;
};
export type OpenFiles = { path: string; tabs: { path: string; dirty: boolean; preview: boolean }[] };
type Shell = { ready: (workspace: string, handle: FilesHandle | null) => void; report: (workspace: string, files: OpenFiles) => void };

function PhoneButton({ id, size, variant, ...props }: ButtonProps) {
  return <button id={id} type="button" data-size={size} data-variant={variant} {...props}/>;
}
function PhoneEditor({ id, path, value, writable, change, reveal }: EditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const field = ref.current;
    if (!field || !reveal) return;
    let offset = 0;
    for (let line = 1; line < reveal.line; line++) {
      const next = field.value.indexOf("\n", offset);
      if (next < 0) break;
      offset = next + 1;
    }
    field.focus();
    field.setSelectionRange(offset, offset);
    field.scrollTop = (reveal.line - 1) * (parseFloat(getComputedStyle(field).lineHeight) || 20);
  }, [reveal]);
  return <textarea id={id} ref={ref} aria-label={path} className="w-full min-w-0 font-mono" rows={14}
    readOnly={!writable} spellCheck={false} autoCorrect="off" autoCapitalize="off"
    value={value} onChange={event => change(event.target.value.replace(/\n/g, value.includes("\r\n") ? "\r\n" : "\n"))}/>;
}
export const WorkspaceUI = createContext<{
  Button: ComponentType<ButtonProps>; Editor: ComponentType<EditorProps>; mobile: boolean; wide?: boolean;
}>({ Button: PhoneButton, Editor: PhoneEditor, mobile: true });

type Props = {
  conditional?: boolean;
  outline?: boolean;
  language?: boolean;
  shell?: Shell;
  review: boolean;
  host: string; workspace: string; session: Session; writable: boolean; visible: boolean; changes: boolean;
};
const field = "w-full min-w-0 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-100";
const errorText = (error: unknown) => error instanceof Error ? error.message : "Workspace unavailable.";
const fileName = (path: string) => path.split("/").at(-1);

export function WorkspaceFiles({ session, host, workspace, writable, visible, changes, review, conditional, outline, language, shell }: Props) {
  const { Button, Editor } = useContext(WorkspaceUI);
  const { online, client, listeners } = session;
  const [folder, setFolder] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [query, setQuery] = useState("");
  const [content, setContent] = useState(false);
  const [search, setSearch] = useState<{query: string; content: boolean}>();
  const [partial, setPartial] = useState(false);
  const [drafts] = useState(() => workspaceDrafts(host, client.peer, workspace));
  const [initial] = useState(() => {
    try { return { tabs: writable ? drafts.load(localStorage) : [], failed: false }; }
    catch { return { tabs: [], failed: true }; }
  });
  const [tabs, setTabs] = useState<FileBuffer[]>(initial.tabs);
  const [storageFailed, setStorageFailed] = useState(initial.failed);
  const [path, select] = useState(initial.tabs[0]?.path ?? "");
  type Action = "new" | "rename" | "delete" | "discard";
  const [confirmation, setConfirmation] = useState<{ action: Action; file?: FileBuffer }>();
  const [target, setTarget] = useState("");
  const [diff, setDiff] = useState<{path: string; text: string}>();
  const [inspection, showInspection] = useState<{ path: string; revision: string; items?: Inspection["items"]; preview?: string }>();
  const [reveal, setReveal] = useState<{ line: number }>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [version, update] = useState(0);
  const running = useRef(false);
  const current = tabs.find(tab => tab.path === path);
  const dirty = current && current.base.text !== current.draft;
  const action = confirmation?.action;
  const reviewed = confirmation?.file;
  // A refresh can replace the clean buffer while the user is reading a
  // confirmation. Never apply it to a newer revision or a different draft.
  const stale = action !== "new" && (!current || !reviewed || current.path !== reviewed.path
    || current.base.revision !== reviewed.base.revision || current.draft !== reviewed.draft);
  function setAction(next?: Action) {
    setConfirmation(next ? { action: next, file: current } : undefined);
  }
  const prefix = "host-" + workspace + "-";

  const [preview, setPreview] = useState("");
  const kept = useRef(new Set<string>());
  const handle = useRef<FilesHandle>(null);
  const inside = (parent: string, child: string) => child === parent || child.startsWith(parent + "/");
  handle.current = {
    open(next, { preview: glance = false, line } = {}) {
      if (!glance) {
        kept.current.add(next);
        setPreview(old => old === next ? "" : old);
      }
      if (latest.current.some(tab => tab.path === next)) return choose(next, line);
      setError("");
      void client.call("openFile", { workspace, path: next }).then(base => {
        const replaced = glance && !kept.current.has(next) ? preview : "";
        setTabs(old => old.some(tab => tab.path === next) ? old
          : [...old.filter(tab => tab.path !== replaced || tab.draft !== tab.base.text), { path: next, base, draft: base.text }]);
        if (glance && !kept.current.has(next)) setPreview(next);
        choose(next, line);
      }).catch(err => setError(fileName(next) + ": " + errorText(err)));
    },
    select: next => choose(next),
    close(closing) {
      const tab = latest.current.find(item => item.path === closing);
      if (!tab) return;
      if (tab.draft !== tab.base.text) {
        choose(closing);
        setConfirmation({ action: "discard", file: tab });
      } else drop(item => item === closing);
    },
    moved(from, to) {
      const rename = (old: string) => inside(from, old) ? to + old.slice(from.length) : old;
      setTabs(old => old.map(tab => ({ ...tab, path: rename(tab.path) })));
      kept.current = new Set([...kept.current].map(rename));
      setPreview(rename);
      select(rename);
    },
    removed: gone => drop(item => inside(gone, item)),
    dirty: target => latest.current.some(tab => inside(target, tab.path) && tab.draft !== tab.base.text),
  };
  function drop(gone: (path: string) => boolean) {
    const at = latest.current.findIndex(tab => tab.path === path);
    const rest = latest.current.filter(tab => !gone(tab.path));
    for (const old of [...kept.current]) if (gone(old)) kept.current.delete(old);
    setTabs(rest);
    if (gone(path)) choose(shell ? (rest[at] ?? rest.at(-1))?.path ?? "" : "");
  }
  const refresh = () => update(n => n + 1);

  const ready = shell?.ready, report = shell?.report;
  useEffect(() => {
    if (!ready) return;
    ready(workspace, {
      open: (...args) => handle.current!.open(...args), select: next => handle.current!.select(next),
      close: closing => handle.current!.close(closing), moved: (...args) => handle.current!.moved(...args),
      removed: gone => handle.current!.removed(gone), dirty: target => handle.current!.dirty(target),
    });
    return () => ready(workspace, null);
  }, [ready, workspace]);
  useEffect(() => {
    report?.(workspace, { path, tabs: tabs.map(tab => ({
      path: tab.path, dirty: tab.draft !== tab.base.text, preview: tab.path === preview && tab.draft === tab.base.text,
    })) });
  }, [report, workspace, path, tabs, preview]);

  const latest = useRef(tabs);
  latest.current = tabs;
  useEffect(() => {
    if (!writable || initial.failed) return;
    function persist() {
      try { drafts.save(localStorage, tabs); setStorageFailed(false); }
      catch { setStorageFailed(true); }
    }
    if (!tabs.some(tab => tab.draft !== tab.base.text)) { persist(); return; }
    const timer = setTimeout(persist, 250);
    return () => clearTimeout(timer);
  }, [drafts, initial.failed, tabs, writable]);
  useEffect(() => {
    if (!writable || initial.failed) return;
    const flush = () => {
      try { drafts.save(localStorage, latest.current); }
      catch { setStorageFailed(true); }
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", flush);
      flush();
    };
  }, [drafts, initial.failed, writable]);

  useEffect(() => {
    if (!visible || !online) return;
    const changed = (batch: Change[]) => {
      if (batch.some(event => event.reset || event.changed === workspace || event.history)) refresh();
    };
    listeners.add(changed);
    const timer = setInterval(() => {
      if (!document.hidden && !running.current && (path || changes)) refresh();
    }, 8000);
    return () => { listeners.delete(changed); clearInterval(timer); };
  }, [visible, online, workspace, listeners, path, changes]);

  useEffect(() => {
    if (!online || !visible || busy) return;
    let live = true;
    async function load() {
      setLoading(true);
      try {
        if (path && !changes) {
          const tab = latest.current.find(t => t.path === path);
          const revision = tab?.conflict?.revision ?? tab?.base.revision;
          const remote = conditional && revision
            ? await client.call("refreshFile", { workspace, path, revision })
            : await client.call("openFile", { workspace, path });
          if (!live || !remote) return;
          setTabs(old => old.map(tab => tab.path === path ? refreshBuffer(tab, remote) : tab));
        } else {
          // The Explorer lists folders when it is there.
          if (shell && !changes && !search) { setEntries([]); return; }
          const result = changes ? await client.call("changes", { workspace })
            : search ? await client.call("search", { workspace, ...search })
            : await client.call("entries", { workspace, path: folder });
          if (!live) return;
          setEntries(Array.isArray(result) ? result : result.matches);
          setPartial(!Array.isArray(result) && result.truncated);
        }
      } catch (err) { if (live) setError(errorText(err)); }
      finally { if (live) setLoading(false); }
    }
    void load();
    return () => { live = false; };
  }, [client, online, visible, workspace, path, changes, search, folder, version, busy, conditional]);

  async function perform(work: () => Promise<void>) {
    if (!online || running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try { await work(); }
    catch (err) { setError(errorText(err)); }
    finally { running.current = false; setBusy(false); }
  }
  function inspect(tool: "outline" | "diagnostics" | "format") {
    if (!current || dirty || current.conflict) return;
    const { revision, text } = current.base;
    void perform(async () => {
      const result = await client.call("inspect", { workspace, path, revision, tool });
      showInspection({ path, revision, items: result.items,
        preview: result.edits && formattedDraft(text, result.edits) });
    });
  }
  function choose(next: string, line?: number) {
    showInspection(undefined);
    setReveal(line ? { line } : undefined);
    setAction(undefined);
    setError("");
    select(next);
  }
  function open(entry: Entry) {
    if (entry.directory) { setFolder(entry.path); return; }
    if (changes) {
      void perform(async () => {
        const text = entry.status === "??" ? (await client.call("openFile", { workspace, path: entry.path })).text
          : await client.call("diff", { workspace, path: entry.path });
        setDiff({ path: entry.path, text });
      });
    } else if (tabs.some(tab => tab.path === entry.path)) choose(entry.path, entry.line);
    else void perform(async () => {
      const base = await client.call("openFile", { workspace, path: entry.path });
      setTabs(old => [...old, { path: entry.path, base, draft: base.text }]);
      choose(entry.path, entry.line);
    });
  }
  function save() {
    if (!current || !dirty || current.conflict || !writable || changes || !visible) return;
    const text = current.draft;
    void perform(async () => {
      const { revision } = await client.call("save", { workspace, path, revision: current.base.revision, text });
      setTabs(old => old.map(tab => tab.path === path ? { ...tab, base: { text, revision } } : tab));
    });
  }
  function modify() {
    if (!writable || !action || stale || running.current) return;
    if (action === "discard") {
      drop(item => item === path);
      return;
    }
    void perform(async () => {
      if (action === "new") await client.call("newFile", { workspace, path: target });
      else if (current && !dirty && !current.conflict) {
        const args = { workspace, path, revision: current.base.revision };
        if (action === "rename") await client.call("moveFile", { ...args, destination: target });
        else await client.call("removeFile", args);
        setTabs(old => old.filter(tab => tab.path !== path));
        choose("");
      }
      setAction(undefined);
      if (action !== "delete") {
        setSearch(undefined);
        setFolder(target.split("/").slice(0,-1).join("/"));
      }
    });
  }

  const disabled = !online || busy;
  const editing = shell && !changes && current;
  return <section id={prefix+"files"} className={editing ? "flex h-full min-h-0 min-w-0 flex-col gap-1" : "grid min-w-0 gap-2"}>
    {storageFailed && <p id={prefix+"storage-error"} role="alert" className="text-amber-400">
      Draft recovery is unavailable. Keep this view open until you save your edits.
    </p>}
    {error && <div id={prefix+"error"} role="alert" className="text-red-400">{error}{" "}
      <Button id={prefix+"retry"} size="xs" disabled={disabled} onClick={() => { setError(""); refresh(); }}>Retry</Button>
    </div>}
    {!shell && !changes && tabs.length > 0 && <div id={prefix+"tabs"} className="flex flex-wrap gap-1">
      <Button id={prefix+"browse"} size="xs" disabled={busy} onClick={() => choose("")}>Browse</Button>
      {tabs.map((tab, index) => <Button id={prefix+"tab-"+index} key={tab.path} size="xs" disabled={busy}
        title={tab.path} aria-pressed={tab.path === path} variant={tab.path === path ? "secondary" : "ghost"}
        className="max-w-full" onClick={() => choose(tab.path)}>
        <span id={prefix+"name-"+index} className="truncate">{fileName(tab.path)}{tab.base.text !== tab.draft && " •"}</span>
      </Button>)}
    </div>}
    {(changes || !current) && <>
      {!changes && <form id={prefix+"search"} className="grid min-w-0 gap-1" onSubmit={e => {
        e.preventDefault(); setSearch(query.trim() ? {query, content} : undefined);
      }}>
        <input id={prefix+"query"} className={field} placeholder="Find a file or text" aria-label="Search host workspace" value={query}
          onChange={e => { setQuery(e.target.value); if (!e.target.value) setSearch(undefined); }}/>
        <div id={prefix+"options"} className="flex flex-wrap items-center gap-2">
          <label id={prefix+"label"} className="flex items-center gap-1">
            <input id={prefix+"content"} type="checkbox" checked={content} onChange={e => setContent(e.target.checked)}/>Contents
          </label>
          <Button id={prefix+"find"} size="xs" type="submit" disabled={disabled}>Search</Button>
          {writable && !shell && <Button id={prefix+"new"} size="xs" disabled={disabled} onClick={() => {
            setTarget(folder ? folder + "/" : ""); setAction("new");
          }}>New file</Button>}
        </div>
      </form>}
      {(!shell || changes || search) && <><div id={prefix+"listing"} className="flex items-center gap-2">
        {!changes && folder && <Button id={prefix+"up"} size="xs" onClick={() => setFolder(folder.split("/").slice(0,-1).join("/"))}>Up</Button>}
        <span id={prefix+"folder"} className="min-w-0 flex-1 truncate" title={folder}>{changes ? "Host changes" : shell ? "Results" : folder || "Files"}</span>
        <Button id={prefix+"reload"} size="xs" disabled={disabled || loading} onClick={() => { setDiff(undefined); refresh(); }}>Refresh</Button>
      </div>
      <div id={prefix+"list"} aria-busy={loading} className={shell && !changes ? "min-w-0" : "max-h-[38vh] overflow-auto"}>
        {!entries.length && (loading ? "Loading…" : "No matching files")}
        {entries.map((entry, i) => <button id={prefix+"entry-"+i} type="button" key={entry.path} title={entry.path}
          disabled={disabled} className="block w-full truncate rounded px-1 py-1 text-left hover:bg-zinc-800"
          onClick={() => open(entry)}>
          {entry.status && entry.status + " · "}{changes || search ? entry.path : fileName(entry.path)}{entry.directory && "/"}
          {entry.line && " · " + entry.line + " " + entry.preview}
        </button>)}
        {partial && "More matches available. Narrow the search."}
      </div></>}
      {changes && diff && <pre id={prefix+"diff"} className="max-h-[45vh] overflow-auto whitespace-pre-wrap">{diff.path + "\n" + diff.text}</pre>}
      {changes && review && <HostReview key={diff?.path} session={session} workspace={workspace} selected={diff?.path} refresh={refresh}/>}
    </>}
    {tabs.map((tab,i) => <div id={prefix+"buffer-"+i} key={tab.path} hidden={changes || path !== tab.path}
      className={editing ? "min-h-0 flex-1" : undefined}>
      <Editor id={prefix+"editor-"+i} host={host} workspace={workspace} path={tab.path} value={tab.draft}
        reveal={path === tab.path ? reveal : undefined} fill={!!shell}
        writable={writable && !(busy && (action === "rename" || action === "delete"))}
        change={draft => setTabs(old => old.map(t => t.path === tab.path ? { ...t, draft } : t))} save={save}/>
    </div>)}
    {!changes && current && <div id={prefix+"bar"} className={shell ? "flex max-h-[45%] shrink-0 flex-wrap items-center gap-x-3 gap-y-1 overflow-auto [&>*]:max-w-full" : "contents"}>
      <div id={prefix+"path"} className={shell ? "min-w-0 flex-1 truncate text-zinc-400" : "break-all text-zinc-400"} title={path}>{path} · {dirty ? "Unsaved on this device" : writable ? "Saved" : "Read only"}</div>
      {!dirty && !current.conflict && (outline || language) && <div id={prefix+"tools"} className="grid min-w-0 gap-2">
        <div id={prefix+"tool-actions"} className="flex flex-wrap gap-1">
          {outline && <Button id={prefix+"outline"} size="xs" disabled={disabled} onClick={() => inspect("outline")}>Symbols</Button>}
          {language && <Button id={prefix+"check"} size="xs" disabled={disabled} onClick={() => inspect("diagnostics")}>Check on host</Button>}
          {language && writable && <Button id={prefix+"format"} size="xs" disabled={disabled} onClick={() => inspect("format")}>Preview host formatting</Button>}
        </div>
        {inspection?.path === path && inspection.revision === current.base.revision && <>
          {inspection.items && <div id={prefix+"results"} className="max-h-44 overflow-auto">
            {!inspection.items.length && "No results for this file."}
            {inspection.items.map(({line, label}, i) => <button id={prefix+"result-"+i} type="button" key={i}
              className="block w-full rounded p-1 text-left hover:bg-zinc-800" onClick={() => setReveal({line})}>{line} · {label}</button>)}
          </div>}
          {writable && inspection.preview !== undefined && <>
            <pre id={prefix+"formatted"} className="max-h-52 overflow-auto">{inspection.preview}</pre>
            <Button id={prefix+"accept-format"} size="sm" disabled={disabled} onClick={() => {
              setTabs(old => old.map(t => t === current ? { ...t, draft: inspection.preview! } : t));
              showInspection(undefined);
            }}>Use as unsaved draft</Button>
          </>}
          <Button id={prefix+"dismiss-results"} size="xs" variant="ghost" onClick={() => showInspection(undefined)}>Dismiss</Button>
        </>}
      </div>}
      {current.conflict && <div id={prefix+"conflict"} className="grid gap-2" role="alert">
        The host file changed. Compare your edit above with both versions.
        <pre id={prefix+"base"} className="max-h-32 overflow-auto">Original{"\n"}{current.base.text}</pre>
        <pre id={prefix+"remote"} className="max-h-32 overflow-auto">Host{"\n"}{current.conflict.text}</pre>
        {["Keep my edit", "Use host copy"].map((label, i) => <Button id={prefix+"resolve-"+i} size="sm" key={label}
          onClick={() => setTabs(old => old.map(t => t.path === path && t.conflict
            ? { path, base: t.conflict, draft: i ? t.conflict.text : t.draft } : t))}>{label}</Button>)}
      </div>}
      <div id={prefix+"actions"} className="flex flex-wrap gap-1">
        {writable && <>
          <Button id={prefix+"save"} size="sm" variant="primary" disabled={disabled || !dirty || !!current.conflict} onClick={save}>Save on host</Button>
          {dirty && <Button id={prefix+"discard"} size="sm" disabled={busy} onClick={() => setAction("discard")}>Discard draft</Button>}
          {!shell && <><Button id={prefix+"rename"} size="sm" disabled={disabled || dirty} onClick={() => { setAction("rename"); setTarget(path); }}>Rename</Button>
          <Button id={prefix+"remove"} size="sm" disabled={disabled || dirty} onClick={() => setAction("delete")}>Delete</Button></>}
        </>}
        {!shell && <Button id={prefix+"close"} size="sm" disabled={busy || dirty} onClick={() => { setTabs(old => old.filter(t => t.path !== path)); choose(""); }}>Close</Button>}
      </div>
    </div>}
    {!changes && action && <form id={prefix+"modify"} className="grid gap-2" onSubmit={e => { e.preventDefault(); modify(); }}>
      {action === "discard" ? "Discard your unsaved edits to " + path + " on this device?" :
        action === "delete" ? "Delete " + path + " from the host?" :
        <input id={prefix+"target"} aria-label="Workspace relative path" className={field} value={target} required onChange={e => setTarget(e.target.value)}/>}
      {stale && <span id={prefix+"stale"} role="alert" className="text-amber-400">
        The file changed. Cancel and review it before continuing.
      </span>}
      <Button id={prefix+"confirm"} type="submit" size="sm" disabled={stale || (action === "discard" ? busy : disabled)}>
        {{ discard: "Discard local draft", delete: "Delete on host", new: "Create on host", rename: "Rename on host" }[action]}
      </Button>
      <Button id={prefix+"cancel"} size="sm" disabled={busy} onClick={() => setAction(undefined)}>Cancel</Button>
    </form>}
  </section>;
}
