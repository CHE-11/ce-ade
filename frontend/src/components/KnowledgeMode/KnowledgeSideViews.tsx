import { useEffect, useMemo, useState } from "react";
import type { SearchOptions } from "../../../../types/workbench";
import SearchWorker from "../../workers/knowledge-search.worker?worker";
import type { SearchResponse } from "../../workers/knowledge-search.worker";
import { vaultSearch } from "@/lib/git-client";
import { runDataviewQuery } from "@/lib/knowledge-dataview";
import { localGraphIds } from "@/lib/knowledge-graph-layout";
import {
  backlinks,
  brokenLinks,
  graphEdges,
  orphanNotes,
  outgoing,
  searchNoteHits,
  tagIndex,
  unlinkedMentions,
  type VaultNote,
} from "@/lib/knowledge-index";
import { highlightSearchHit, searchHighlights } from "@/lib/knowledge-search";
import { cn } from "@/lib/cn";
import { listNoteSnapshots, readVaultText, type NoteSnapshot, type SavedQuery } from "@/lib/knowledge-vault-io";
import { DataviewHelp } from "./DataviewHelp";
import { highlightedText, KnowledgeSearchFields } from "./KnowledgeSearchFields";
import { KnowledgeGraphCanvas } from "./KnowledgeGraphCanvas";
import type { HoverHandler } from "./KnowledgeHoverPreview";

type Open = (path: string) => void;

export function KnowledgeSearchView({ root, notes, unsaved, current, revision, onOpen, onAsk, onHover }: {
  root: string;
  notes: VaultNote[];
  /** Notes with unsaved text. The index holds only what is on disk, so these are searched here. */
  unsaved: string[];
  /** Notes linked to this one rank higher. */
  current: string | null;
  /** Grows when the index has new content. */
  revision: number;
  onOpen: (path: string, heading?: string) => void;
  onAsk: (question: string) => void;
  onHover?: HoverHandler;
}) {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<SearchOptions>({ caseSensitive: false, wholeWord: false, regex: false, include: "", exclude: "" });
  const wanted = options.regex ? query : query.trim();
  // The ranked index limits results before filtering. Search the full draft-aware catalog for custom matches.
  const filtered = options.include.trim() || options.exclude.trim();
  const customMatch = wanted && (options.caseSensitive || options.wholeWord || options.regex);
  const catalog = filtered || customMatch ? notes : null;
  const rankFrom = catalog ? null : current;
  const indexVersion = catalog ? 0 : revision;
  const request = useMemo(() => ({ root, wanted, options, catalog, rankFrom, indexVersion }), [root, wanted, options, catalog, rankFrom, indexVersion]);
  const [result, setResult] = useState<{ request: typeof request; response: SearchResponse } | null>(null);
  const found = result?.request === request ? result.response : null;
  const pending = Boolean(root && (wanted || catalog) && !found);
  useEffect(() => {
    const { root, wanted, catalog, options, rankFrom } = request;
    if (!root || (!wanted && !catalog)) {
      setResult(null);
      return;
    }
    let latest = true;
    let worker: Worker | undefined;
    let timeout: number | undefined;
    function finish(response: SearchResponse) {
      window.clearTimeout(timeout);
      worker?.terminate();
      if (latest) setResult({ request, response });
    }
    const timer = window.setTimeout(() => {
      if (!catalog) {
        void vaultSearch(root, wanted, rankFrom)
          .then(hits => finish({ hits, error: "" }))
          .catch(reason => finish({ hits: [], error: String(reason) }));
        return;
      }
      try {
        worker = new SearchWorker();
        worker.onmessage = (event: MessageEvent<SearchResponse>) => finish(event.data);
        worker.onerror = event => finish({ hits: [], error: event.message || "Could not search notes." });
        timeout = window.setTimeout(() => finish({ hits: [], error: "Search timed out. Narrow the pattern and try again." }), 5000);
        worker.postMessage({ notes: catalog.map(({ path, title, tags, text, headings }) => ({ path, title, tags, text, headings })), query: wanted, options });
      } catch (reason) {
        finish({ hits: [], error: String(reason) });
      }
    }, 120);
    return () => {
      latest = false;
      window.clearTimeout(timer);
      window.clearTimeout(timeout);
      worker?.terminate();
    };
  }, [request]);
  const hits = useMemo(() => {
    if (pending || (catalog && found?.error)) return [];
    const highlight = searchHighlights(catalog ? "" : wanted);
    const local = (list: VaultNote[]) => searchNoteHits(list, wanted).map(({ note, snippet }) => ({
      note, heading: "", snippet, highlights: highlightSearchHit(highlight, note, "", snippet),
    }));
    if (!found || found.error) return local(notes);
    const byPath = new Map(notes.map(note => [note.path, note]));
    const matches = found.hits.flatMap(hit => {
      const note = byPath.get(hit.path);
      if (!note || (!catalog && unsaved.includes(hit.path))) return [];
      const { heading, snippet } = hit;
      const highlights = hit.highlights ?? highlightSearchHit(highlight, note, heading, snippet);
      return [{ note, heading, snippet, highlights }];
    });
    return catalog ? matches : [...local(notes.filter(note => unsaved.includes(note.path))), ...matches];
  }, [notes, unsaved, wanted, found, catalog, pending]);
  return (
    <div id="knowledge-search-view" className="flex min-h-0 flex-1 flex-col">
      <KnowledgeSearchFields
        query={query}
        options={options}
        status={pending ? "Searching…" : catalog && found?.error ? "Search failed" : hits.length + (hits.length === 1 ? " note" : " notes")}
        onQuery={setQuery}
        onOptions={setOptions}
        onEnter={() => { if (wanted && hits[0]) onOpen(hits[0].note.absolute, hits[0].heading || undefined); }}
      />
      {wanted && !options.regex && (
        <button id="knowledge-search-ask" type="button" className="mx-2 mb-1 truncate rounded px-2 py-1 text-left text-xs text-zinc-300 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-sky-400" onClick={() => onAsk(wanted)}>Ask vault: {wanted}</button>
      )}
      {found?.error && <p id="knowledge-search-error" role="alert" className="px-3 pb-1 text-[11px] break-words text-amber-200">{!catalog && "Ranked search is unavailable, so these are plain matches. "}{found.error}</p>}
      <div id="knowledge-search-results" className="min-h-0 flex-1 overflow-auto">
        {hits.map((hit, index) => (
          <button
            id={"knowledge-search-hit-" + index}
            key={hit.note.path + "#" + hit.heading + index}
            type="button"
            title={hit.note.path}
            className="block w-full px-3 py-1.5 text-left hover:bg-zinc-800 focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-sky-400"
            onMouseEnter={event => onHover?.(hit.note, event)}
            onClick={() => onOpen(hit.note.absolute, hit.heading || undefined)}
          >
            <span id={"knowledge-search-title-" + index} className="block truncate text-xs text-zinc-100">
              {highlightedText("knowledge-search-title-" + index, hit.note.title, hit.highlights.title)}
              {hit.heading && hit.heading !== hit.note.title && (
                <span id={"knowledge-search-heading-" + index} className="text-zinc-500">
                  {" › "}{highlightedText("knowledge-search-heading-" + index, hit.heading, hit.highlights.heading)}
                </span>
              )}
            </span>
            <span id={"knowledge-search-snippet-" + index} className="block truncate text-[11px] text-zinc-500">
              {highlightedText("knowledge-search-snippet-" + index, hit.snippet, hit.highlights.snippet, true)}
            </span>
          </button>
        ))}
        {!pending && !hits.length && !found?.error && <p id="knowledge-search-empty" className="p-3 text-xs text-zinc-500">No matching notes.</p>}
      </div>
    </div>
  );
}

export function KnowledgeTagsView({ notes, active, onSelect, onOpen, onHover }: {
  notes: VaultNote[];
  active: string;
  onSelect: (tag: string) => void;
  onOpen: Open;
  onHover?: HoverHandler;
}) {
  const tags = useMemo(() => tagIndex(notes), [notes]);
  const tagged = notes.filter(note => note.tags.includes(active));
  useEffect(() => {
    if (active) document.querySelector("#knowledge-tags-view [aria-pressed=true]")?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <div id="knowledge-tags-view" className="flex min-h-0 flex-1 flex-col overflow-auto">
      {tags.map(([tag, paths], index) => (
        <button
          id={"knowledge-tag-" + index}
          key={tag}
          type="button"
          className={cn("flex items-center justify-between px-3 py-1 text-left text-xs", active === tag ? "bg-zinc-800 text-white" : "text-zinc-300 hover:bg-zinc-800")}
          aria-pressed={active === tag}
          onMouseEnter={event => onHover?.(tag, event)}
          onClick={() => onSelect(tag)}
        >
          <span id={"knowledge-tag-name-" + index}>#{tag}</span>
          <span id={"knowledge-tag-count-" + index} className="text-zinc-500">{paths.length}</span>
        </button>
      ))}
      {!tags.length && <p id="knowledge-tags-empty" className="p-3 text-xs text-zinc-500">No tags yet. Add #tags or frontmatter tags.</p>}
      {active && tagged.map((note, index) => (
        <button id={"knowledge-tag-note-" + index} key={note.path} type="button" className="px-5 py-1 text-left text-xs text-sky-300 hover:underline" onClick={() => onOpen(note.absolute)}>{note.title}</button>
      ))}
    </div>
  );
}

export function KnowledgeTagResults({ id, tag, notes, onOpen, onHover }: {
  id: string;
  tag: string;
  notes: VaultNote[];
  onOpen: (path: string, newTab: boolean) => void;
  onHover?: HoverHandler;
}) {
  const matches = notes.filter(note => note.tags.includes(tag));
  return (
    <section id={id} className="min-h-0 flex-1 overflow-auto px-4 py-3">
      <h2 id={id + "-title"} className="mb-2 text-sm font-medium break-words text-zinc-100">#{tag}</h2>
      {!matches.length && <p id={id + "-empty"} className="text-xs text-zinc-400">No notes with this tag.</p>}
      {matches.map((note, index) => (
        <button
          id={id + "-note-" + index}
          key={note.path}
          type="button"
          title={note.path}
          className="flex w-full items-baseline gap-3 rounded py-1 text-left text-xs hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-sky-400"
          onMouseEnter={event => onHover?.(note, event)}
          onClick={event => onOpen(note.absolute, event.ctrlKey || event.metaKey)}
        >
          <span id={id + "-name-" + index} className="max-w-full truncate text-sky-300">{note.title}</span>
          <span id={id + "-path-" + index} className="min-w-0 truncate text-zinc-400">{note.path}</span>
        </button>
      ))}
    </section>
  );
}

export function KnowledgeGraphView({ notes, active, local, setLocal, onOpen }: {
  notes: VaultNote[];
  active: string;
  local: boolean;
  setLocal: (local: boolean) => void;
  onOpen: Open;
}) {
  const [orphans, setOrphans] = useState(true);
  const [tag, setTag] = useState("");
  const [folder, setFolder] = useState("");
  const activeNote = notes.find(note => note.absolute === active);
  const tags = useMemo(() => tagIndex(notes).map(([name]) => name), [notes]);
  const folders = useMemo(() => [...new Set(notes.map(note => note.path.split("/").slice(0, -1).join("/")).filter(Boolean))].sort(), [notes]);
  const shown = useMemo(() => {
    let pool = notes;
    if (tag) pool = pool.filter(note => note.tags.includes(tag));
    if (folder) pool = pool.filter(note => note.path === folder || note.path.startsWith(folder + "/"));
    if (!orphans) pool = pool.filter(note => note.inlinks.length || note.resolved.length);
    if (local && activeNote) {
      const keep = localGraphIds(activeNote.path, graphEdges(notes), 1);
      pool = pool.filter(note => keep.has(note.path));
    }
    return pool;
  }, [activeNote, folder, local, notes, orphans, tag]);
  return (
    <div id="knowledge-graph-view" className="flex min-h-0 flex-1 flex-col overflow-auto p-2">
      <div id="knowledge-graph-filters" className="mb-2 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2">
        <label id="knowledge-graph-local-label" className="flex items-center gap-2 text-[11px] text-zinc-400">
          <input id="knowledge-graph-local" type="checkbox" checked={local} onChange={event => setLocal(event.target.checked)} />
          Local graph
        </label>
        <label id="knowledge-graph-orphans-label" className="flex items-center gap-2 text-[11px] text-zinc-400">
          <input id="knowledge-graph-orphans" type="checkbox" checked={orphans} onChange={event => setOrphans(event.target.checked)} />
          Show orphans
        </label>
        <select id="knowledge-graph-tag" value={tag} className="min-w-0 max-w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-200" onChange={event => setTag(event.target.value)}>
          <option id="knowledge-graph-tag-all" value="">All tags</option>
          {tags.map(name => <option id={"knowledge-graph-tag-" + name} key={name} value={name}>#{name}</option>)}
        </select>
        <select id="knowledge-graph-folder" value={folder} className="min-w-0 max-w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-200" onChange={event => setFolder(event.target.value)}>
          <option id="knowledge-graph-folder-all" value="">All folders</option>
          {folders.map(name => <option id={"knowledge-graph-folder-" + name} key={name} value={name}>{name}</option>)}
        </select>
      </div>
      {shown.length ? (
        <KnowledgeGraphCanvas
          key={JSON.stringify([local, local && active, orphans, tag, folder])}
          notes={shown}
          active={active}
          onOpen={onOpen}
        />
      ) : (
        <p id="knowledge-graph-empty" className="p-2 text-xs text-zinc-400">
          {notes.length ? "No notes match. Try changing the graph filters." : "Open a vault with notes to see the graph."}
        </p>
      )}
    </div>
  );
}

function DataviewResults({ id, result, onOpen }: { id: string; result: ReturnType<typeof runDataviewQuery>; onOpen: Open }) {
  if (result.error) return <p id={id + "-error"} className="text-xs text-amber-300">{result.error}</p>;
  if (!result.rows.length) return <p id={id + "-empty"} className="text-xs text-zinc-500">No matches.</p>;
  if (result.groups?.length) {
    return (
      <div id={id}>
        {result.groups.map(group => (
          <div id={id + "-group-" + group.key} key={group.key} className="mb-2">
            <p id={id + "-group-title-" + group.key} className="px-1 py-1 text-[11px] text-zinc-500">{group.key}</p>
            <DataviewResults id={id + "-group-rows-" + group.key} result={{ ...result, groups: undefined, rows: group.rows }} onOpen={onOpen} />
          </div>
        ))}
      </div>
    );
  }
  if (result.query.kind === "LIST") {
    return (
      <div id={id}>
        {result.rows.map((row, index) => (
          <button id={id + "-row-" + index} key={row.note.path + index} type="button" className="block w-full px-1 py-1 text-left text-xs text-sky-300 hover:underline" onClick={() => onOpen(row.note.absolute)}>
            {row.note.title}
          </button>
        ))}
      </div>
    );
  }
  const { columns } = result.query;
  return (
    <div id={id} className="overflow-x-auto">
      <table id={id + "-table"} className="border-collapse text-[11px]">
        <thead id={id + "-head"}>
          <tr id={id + "-head-row"}>
            {columns.map(column => <th id={id + "-head-" + column} key={column} className="border border-zinc-700 px-1 py-0.5 text-left">{column}</th>)}
          </tr>
        </thead>
        <tbody id={id + "-body"}>
          {result.rows.map((row, index) => (
            <tr id={id + "-row-" + index} key={row.note.path + ":" + index}>
              {columns.map(column => (
                <td id={id + "-cell-" + index + "-" + column} key={column} className="border border-zinc-800 px-1 py-0.5">
                  {column === "file.link" || column === "file.name" ? (
                    <button id={id + "-cell-link-" + index + "-" + column} type="button" className="text-sky-300 hover:underline" onClick={() => onOpen(row.note.absolute)}>{row.values[column] || row.note.title}</button>
                  ) : row.values[column]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function KnowledgeDataviewPanel({ notes, current, saved = [], onOpen, onSaveQuery }: {
  notes: VaultNote[];
  current: VaultNote | null;
  saved?: SavedQuery[];
  onOpen: Open;
  onSaveQuery?: (name: string, query: string) => void;
}) {
  const [query, setQuery] = useState("TABLE file.mtime, file.tags\nSORT file.name ASC");
  const [ran, setRan] = useState(query);
  const result = useMemo(() => runDataviewQuery(ran, notes, current), [ran, notes, current]);
  return (
    <div id="knowledge-dataview-panel" className="flex min-h-0 flex-1 flex-col gap-2 p-2">
      <textarea id="knowledge-dataview-query" aria-label="Dataview query" value={query} className="h-28 rounded border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-100 outline-none focus-visible:border-sky-400" onChange={event => setQuery(event.target.value)} />
      <div id="knowledge-dataview-actions" className="flex gap-2">
        <button id="knowledge-dataview-run" type="button" className="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-100 hover:bg-zinc-700" onClick={() => setRan(query)}>Run query</button>
        <button id="knowledge-dataview-save" type="button" className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800" onClick={() => onSaveQuery?.(query.split("\n")[0] || "Query", query)}>Save query</button>
      </div>
      <DataviewHelp notes={notes} />
      {saved.map(item => (
        <button id={"knowledge-dataview-saved-" + item.id} key={item.id} type="button" className="text-left text-[11px] text-zinc-400 hover:text-white" onClick={() => { setQuery(item.query); setRan(item.query); }}>{item.name}</button>
      ))}
      <div id="knowledge-dataview-results" className="min-h-0 flex-1 overflow-auto">
        <DataviewResults id="knowledge-dataview-table" result={result} onOpen={onOpen} />
      </div>
    </div>
  );
}

export function KnowledgeBrokenView({ notes, onOpen }: { notes: VaultNote[]; onOpen: Open }) {
  const rows = brokenLinks(notes);
  return (
    <div id="knowledge-broken-view" className="min-h-0 flex-1 overflow-auto p-2">
      {rows.map((row, index) => (
        <button id={"knowledge-broken-" + index} key={row.note.path + row.target} type="button" className="block w-full px-1 py-1 text-left text-xs text-amber-300 hover:underline" onClick={() => onOpen(row.note.absolute)}>
          {row.note.title} → {row.target}
        </button>
      ))}
      {!rows.length && <p id="knowledge-broken-empty" className="text-xs text-zinc-500">No broken links.</p>}
    </div>
  );
}

export function KnowledgeOrphansView({ notes, onOpen }: { notes: VaultNote[]; onOpen: Open }) {
  const rows = orphanNotes(notes);
  return (
    <div id="knowledge-orphans-view" className="min-h-0 flex-1 overflow-auto p-2">
      {rows.map((note, index) => (
        <button id={"knowledge-orphan-" + index} key={note.path} type="button" className="block w-full px-1 py-1 text-left text-xs text-sky-300 hover:underline" onClick={() => onOpen(note.absolute)}>{note.title}</button>
      ))}
      {!rows.length && <p id="knowledge-orphans-empty" className="text-xs text-zinc-500">No orphan notes.</p>}
    </div>
  );
}

export function KnowledgeTrashView({ items, onRestore }: { items: { name: string; path: string }[]; onRestore: (path: string) => void }) {
  return (
    <div id="knowledge-trash-view" className="min-h-0 flex-1 overflow-auto p-2">
      {items.map((item, index) => (
        <div id={"knowledge-trash-" + index} key={item.path} className="flex items-center justify-between gap-2 py-1">
          <span id={"knowledge-trash-name-" + index} className="truncate text-xs text-zinc-300">{item.name}</span>
          <button id={"knowledge-trash-restore-" + index} type="button" className="text-[11px] text-sky-300 hover:underline" onClick={() => onRestore(item.path)}>Restore</button>
        </div>
      ))}
      {!items.length && <p id="knowledge-trash-empty" className="text-xs text-zinc-500">Trash is empty.</p>}
    </div>
  );
}

export function KnowledgeRecoveryView({ root, relative, enabled, savedAt, savedText, dirty, saving, onRestore }: {
  root: string;
  relative: string;
  enabled: boolean;
  savedAt?: number;
  savedText?: string;
  dirty: boolean;
  saving: boolean;
  onRestore: (text: string) => Promise<boolean>;
}) {
  const [items, setItems] = useState<NoteSnapshot[] | null>(null);
  const [selected, setSelected] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [restoring, setRestoring] = useState(false);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    if (!relative) return;
    let live = true;
    void listNoteSnapshots(root, relative).then(next => {
      if (!live) return;
      setItems(next);
      setSelected(path => next.some(item => item.path === path) ? path : "");
    }).catch(reason => {
      if (live) setError("Could not load snapshots. " + String(reason));
    });
    return () => { live = false; };
  }, [root, relative, savedAt, refresh]);

  useEffect(() => {
    if (!selected) return;
    let live = true;
    void readVaultText(root, selected).then(text => {
      if (live) setPreview(text);
    }).catch(reason => {
      if (live) setError("Could not read this snapshot. " + String(reason));
    });
    return () => { live = false; };
  }, [root, selected, refresh]);

  async function restore(text: string) {
    setRestoring(true);
    try {
      if (await onRestore(text)) {
        setSelected("");
        setRestored(true);
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      setRestoring(false);
    }
  }

  const action = "rounded px-2 py-1 font-medium text-sky-300 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-sky-400 disabled:opacity-50";
  return (
    <div id="knowledge-recovery-view" className="min-h-0 flex-1 overflow-auto p-2 text-xs text-zinc-400">
      {!relative ? (
        <p id="knowledge-recovery-no-note" className="p-1">Open a Markdown note to see its snapshots.</p>
      ) : (
        <>
          <p id="knowledge-recovery-file" className="px-1 py-1 font-medium wrap-anywhere text-zinc-200">{relative}</p>
          {!enabled && <p id="knowledge-recovery-disabled" className="p-1">New snapshots are off in Knowledge settings → Recovery.</p>}
          {error && (
            <div id="knowledge-recovery-error" role="alert" className="p-1 wrap-anywhere text-red-400">
              {error}
              <button id="knowledge-recovery-retry" type="button" className={action} onClick={() => { setError(""); setPreview(null); setRefresh(value => value + 1); }}>Retry</button>
            </div>
          )}
          {restored && <p id="knowledge-recovery-success" role="status" className="p-1">Snapshot restored and saved.</p>}
          {!items && !error && <p id="knowledge-recovery-loading" role="status" className="p-1">Loading snapshots…</p>}
          {items?.length === 0 && enabled && <p id="knowledge-recovery-empty" className="p-1">No snapshots yet. Save a change to keep the previous version here.</p>}
          {items?.map((item, index) => {
            const id = "knowledge-recovery-" + index;
            const expanded = selected === item.path;
            return (
              <div id={id} key={item.path} className="border-b border-zinc-800 py-1">
                <button id={id + "-toggle"} type="button" aria-expanded={expanded} disabled={restoring}
                  className={cn("w-full rounded px-1 py-1.5 text-left text-zinc-300 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-sky-400", expanded && "bg-zinc-800 text-zinc-100")}
                  onClick={() => {
                    setPreview(null);
                    setError("");
                    setRestored(false);
                    setSelected(expanded ? "" : item.path);
                  }}>
                  <span id={id + "-date"} className="block">{new Date(item.stamp).toLocaleString()}</span>
                  <span id={id + "-action"} className="text-[11px] text-zinc-400">{expanded ? "Hide preview" : "Preview"}</span>
                </button>
                {expanded && !error && (preview === null ? (
                  <p id={id + "-loading"} role="status" className="p-1">Loading preview…</p>
                ) : (
                  <>
                    <pre id={id + "-preview"} tabIndex={0} className="my-1 max-h-64 overflow-auto rounded bg-zinc-950 p-2 font-sans whitespace-pre-wrap wrap-anywhere text-zinc-300">{preview || "Empty note"}</pre>
                    {dirty && !saving && <p id={id + "-dirty"} className="p-1">Save your edits before restoring.</p>}
                    <button id={"knowledge-recovery-restore-" + index} type="button" className={action}
                      disabled={dirty || saving || restoring || preview === savedText} onClick={() => void restore(preview)}>
                      {restoring ? "Restoring…" : preview === savedText ? "Matches saved note" : "Restore snapshot"}
                    </button>
                  </>
                ))}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

export function KnowledgeBacklinksView({ notes, path, onOpen, onLinkMention }: { notes: VaultNote[]; path: string; onOpen: Open; onLinkMention?: (note: VaultNote) => void }) {
  const linked = backlinks(notes, path);
  const mentions = unlinkedMentions(notes, path);
  return (
    <div id="knowledge-backlinks-view" className="min-h-0 flex-1 overflow-auto p-2">
      <p id="knowledge-backlinks-linked-label" className="px-1 pb-1 text-[11px] text-zinc-500">Linked mentions</p>
      {linked.map((note, index) => (
        <button id={"knowledge-backlink-" + index} key={note.path} type="button" className="block w-full px-1 py-1 text-left text-xs text-sky-300 hover:underline" onClick={() => onOpen(note.absolute)}>{note.title}</button>
      ))}
      {!linked.length && <p id="knowledge-backlinks-empty" className="px-1 text-xs text-zinc-500">No notes link here yet.</p>}
      <p id="knowledge-backlinks-unlinked-label" className="mt-3 px-1 pb-1 text-[11px] text-zinc-500">Unlinked mentions</p>
      {mentions.map((note, index) => (
        <div id={"knowledge-unlinked-row-" + index} key={note.path} className="flex items-center gap-2 px-1 py-1">
          <button id={"knowledge-unlinked-" + index} type="button" className="min-w-0 flex-1 truncate text-left text-xs text-zinc-300 hover:underline" onClick={() => onOpen(note.absolute)}>{note.title}</button>
          {onLinkMention && <button id={"knowledge-unlinked-link-" + index} type="button" className="text-[11px] text-sky-300 hover:underline" onClick={() => onLinkMention(note)}>Link</button>}
        </div>
      ))}
      {!mentions.length && <p id="knowledge-unlinked-empty" className="px-1 text-xs text-zinc-500">No unlinked mentions.</p>}
    </div>
  );
}

export function KnowledgeOutgoingView({ notes, path, onOpen }: { notes: VaultNote[]; path: string; onOpen: Open }) {
  const links = outgoing(notes, path);
  return (
    <div id="knowledge-outgoing-view" className="min-h-0 flex-1 overflow-auto p-2">
      {links.map((note, index) => (
        <button id={"knowledge-outgoing-" + index} key={note.path} type="button" className="block w-full px-1 py-1 text-left text-xs text-sky-300 hover:underline" onClick={() => onOpen(note.absolute)}>{note.title}</button>
      ))}
      {!links.length && <p id="knowledge-outgoing-empty" className="text-xs text-zinc-500">This note has no outgoing wiki links.</p>}
    </div>
  );
}

export function KnowledgeOutlineView({ note, onHeading }: { note: VaultNote | null; onHeading: (line: number, text: string) => void }) {
  return (
    <div id="knowledge-outline-view" className="min-h-0 flex-1 overflow-auto p-2">
      {note?.headings.map((heading, index) => (
        <button id={"knowledge-outline-" + index} key={heading.line} type="button" className="block w-full truncate px-1 py-1 text-left text-xs text-zinc-300 hover:bg-zinc-800" style={{ paddingLeft: 4 + heading.level * 8 }} onClick={() => onHeading(heading.line, heading.text)}>
          {heading.text}
        </button>
      ))}
      {!note?.headings.length && <p id="knowledge-outline-empty" className="text-xs text-zinc-500">No headings in this note.</p>}
    </div>
  );
}
