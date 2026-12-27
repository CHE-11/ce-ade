import { useEffect, useMemo, useState } from "react";
import type { VaultHit } from "../../../../types/git";
import { vaultSearch } from "@/lib/git-client";
import { runDataviewQuery } from "@/lib/knowledge-dataview";
import { forceLayout, localGraphIds } from "@/lib/knowledge-graph-layout";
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
import { formatPropertyValue, noteProperties, parsePropertyInput, setNoteProperty } from "@/lib/knowledge-properties";
import { cn } from "@/lib/cn";
import type { SavedQuery } from "@/lib/knowledge-vault-io";

type Open = (path: string) => void;
type HoverNote = (note: VaultNote | null, x: number, y: number, open?: boolean) => void;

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
  onHover?: HoverNote;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ hits: VaultHit[]; error: string } | null>(null);
  const wanted = query.trim();
  useEffect(() => {
    if (!wanted || !root) return;
    let latest = true;
    const timer = window.setTimeout(() => {
      void vaultSearch(root, wanted, current)
        .then(hits => { if (latest) setFound({ hits, error: "" }); })
        .catch(reason => { if (latest) setFound({ hits: [], error: String(reason) }); });
    }, 120);
    return () => { latest = false; window.clearTimeout(timer); };
  }, [root, wanted, current, revision]);
  const hits = useMemo(() => {
    const local = (list: VaultNote[]) => searchNoteHits(list, query).map(hit => ({ note: hit.note, heading: "", snippet: hit.snippet }));
    if (!wanted || !found || found.error) return local(notes);
    const byPath = new Map(notes.map(note => [note.path, note]));
    const ranked = found.hits.flatMap(hit => {
      const note = byPath.get(hit.path);
      return note && !unsaved.includes(hit.path) ? [{ note, heading: hit.heading, snippet: hit.snippet }] : [];
    });
    return [...local(notes.filter(note => unsaved.includes(note.path))), ...ranked];
  }, [notes, unsaved, query, wanted, found]);
  return (
    <div id="knowledge-search-view" className="flex min-h-0 flex-1 flex-col">
      <input id="knowledge-search-input" value={query} placeholder="Search notes, tag: path: file: task:" className="m-2 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 outline-none" onChange={event => setQuery(event.target.value)} />
      {wanted && (
        <button id="knowledge-search-ask" type="button" className="mx-2 mb-1 truncate rounded px-2 py-1 text-left text-xs text-zinc-300 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-sky-400" onClick={() => onAsk(wanted)}>Ask vault: {wanted}</button>
      )}
      {wanted && found?.error && <p id="knowledge-search-error" className="px-3 pb-1 text-[11px] text-amber-200">Ranked search is unavailable, so these are plain matches. {found.error}</p>}
      <div id="knowledge-search-results" className="min-h-0 flex-1 overflow-auto">
        {hits.map((hit, index) => (
          <button
            id={"knowledge-search-hit-" + index}
            key={hit.note.path + "#" + hit.heading + index}
            type="button"
            className="block w-full px-3 py-1.5 text-left hover:bg-zinc-800"
            onMouseEnter={event => onHover?.(hit.note, event.clientX, event.clientY, event.ctrlKey || event.metaKey)}
            onMouseMove={event => (event.ctrlKey || event.metaKey) && onHover?.(hit.note, event.clientX, event.clientY, true)}
            onMouseLeave={() => onHover?.(null, 0, 0)}
            onClick={event => {
              if (event.ctrlKey || event.metaKey) onHover?.(hit.note, event.clientX, event.clientY, true);
              onOpen(hit.note.absolute, hit.heading || undefined);
            }}
          >
            <span id={"knowledge-search-title-" + index} className="block truncate text-xs text-zinc-100">
              {hit.note.title}
              {hit.heading && hit.heading !== hit.note.title && <span id={"knowledge-search-heading-" + index} className="text-zinc-500"> › {hit.heading}</span>}
            </span>
            <span id={"knowledge-search-snippet-" + index} className="block truncate text-[11px] text-zinc-500">{hit.snippet}</span>
          </button>
        ))}
        {!hits.length && <p id="knowledge-search-empty" className="p-3 text-xs text-zinc-500">No matching notes.</p>}
      </div>
    </div>
  );
}

export function KnowledgeTagsView({ notes, onOpen, onHoverTag }: { notes: VaultNote[]; onOpen: Open; onHoverTag?: (tag: string | null, x: number, y: number, open?: boolean) => void }) {
  const tags = useMemo(() => tagIndex(notes), [notes]);
  const [active, setActive] = useState("");
  const tagged = notes.filter(note => note.tags.includes(active));
  return (
    <div id="knowledge-tags-view" className="flex min-h-0 flex-1 flex-col overflow-auto">
      {tags.map(([tag, paths], index) => (
        <button
          id={"knowledge-tag-" + index}
          key={tag}
          type="button"
          className={cn("flex items-center justify-between px-3 py-1 text-left text-xs", active === tag ? "bg-zinc-800 text-white" : "text-zinc-300 hover:bg-zinc-800")}
          onMouseEnter={event => onHoverTag?.(tag, event.clientX, event.clientY, event.ctrlKey || event.metaKey)}
          onMouseMove={event => (event.ctrlKey || event.metaKey) && onHoverTag?.(tag, event.clientX, event.clientY, true)}
          onMouseLeave={() => onHoverTag?.(null, 0, 0)}
          onClick={event => {
            if (event.ctrlKey || event.metaKey) onHoverTag?.(tag, event.clientX, event.clientY, true);
            setActive(tag);
          }}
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

export function KnowledgeGraphView({ notes, active, localDefault = false, onOpen }: { notes: VaultNote[]; active: string; localDefault?: boolean; onOpen: Open }) {
  const [local, setLocal] = useState(localDefault);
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
  const edges = graphEdges(shown);
  const points = useMemo(() => forceLayout(shown.map(note => note.path), edges, 320, 280, Math.min(120, 40 + shown.length)), [edges, shown]);
  const byPath = new Map(points.map(point => [point.id, point]));
  return (
    <div id="knowledge-graph-view" className="flex min-h-0 flex-1 flex-col overflow-auto p-2">
      <div id="knowledge-graph-filters" className="mb-2 flex flex-col gap-1">
        <label id="knowledge-graph-local-label" className="flex items-center gap-2 text-[11px] text-zinc-400">
          <input id="knowledge-graph-local" type="checkbox" checked={local} onChange={event => setLocal(event.target.checked)} />
          Local graph
        </label>
        <label id="knowledge-graph-orphans-label" className="flex items-center gap-2 text-[11px] text-zinc-400">
          <input id="knowledge-graph-orphans" type="checkbox" checked={orphans} onChange={event => setOrphans(event.target.checked)} />
          Show orphans
        </label>
        <select id="knowledge-graph-tag" value={tag} className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-200" onChange={event => setTag(event.target.value)}>
          <option id="knowledge-graph-tag-all" value="">All tags</option>
          {tags.map(name => <option id={"knowledge-graph-tag-" + name} key={name} value={name}>#{name}</option>)}
        </select>
        <select id="knowledge-graph-folder" value={folder} className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-200" onChange={event => setFolder(event.target.value)}>
          <option id="knowledge-graph-folder-all" value="">All folders</option>
          {folders.map(name => <option id={"knowledge-graph-folder-" + name} key={name} value={name}>{name}</option>)}
        </select>
      </div>
      {!shown.length && <p id="knowledge-graph-empty" className="p-2 text-xs text-zinc-500">Open a vault with notes to see the graph.</p>}
      {!!shown.length && (
        <svg id="knowledge-graph-svg" viewBox="0 0 320 280" className="h-full w-full">
          {edges.map((edge, index) => {
            const from = byPath.get(edge.from);
            const to = byPath.get(edge.to);
            if (!from || !to) return null;
            return <line id={"knowledge-graph-edge-" + index} key={edge.from + edge.to} x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke="#3f3f46" />;
          })}
          {shown.map((note, index) => {
            const point = byPath.get(note.path);
            if (!point) return null;
            return (
              <g id={"knowledge-graph-node-" + index} key={note.path} className="cursor-pointer" onClick={() => onOpen(note.absolute)}>
                <circle id={"knowledge-graph-dot-" + index} cx={point.x} cy={point.y} r={note.absolute === active ? 7 : 5} fill={note.absolute === active ? "#7dd3fc" : "#a1a1aa"} />
                <text id={"knowledge-graph-label-" + index} x={point.x + 8} y={point.y + 3} fill="#d4d4d8" fontSize="9">{note.title}</text>
              </g>
            );
          })}
        </svg>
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
  const columns = result.query.kind === "TASK" ? ["task", "note"] : result.query.columns;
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
            <tr id={id + "-row-" + index} key={row.note.path + ":" + (row.task?.line ?? index)}>
              {result.query.kind === "TASK" ? (
                <>
                  <td id={id + "-task-" + index} className="border border-zinc-800 px-1 py-0.5">{row.task?.done ? "[x] " : "[ ] "}{row.task?.text}</td>
                  <td id={id + "-note-" + index} className="border border-zinc-800 px-1 py-0.5">
                    <button id={id + "-note-link-" + index} type="button" className="text-sky-300 hover:underline" onClick={() => onOpen(row.note.absolute)}>{row.note.title}</button>
                  </td>
                </>
              ) : columns.map(column => (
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
      <textarea id="knowledge-dataview-query" value={query} className="h-28 rounded border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-100 outline-none" onChange={event => setQuery(event.target.value)} />
      <div id="knowledge-dataview-actions" className="flex gap-2">
        <button id="knowledge-dataview-run" type="button" className="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-100 hover:bg-zinc-700" onClick={() => setRan(query)}>Run query</button>
        <button id="knowledge-dataview-save" type="button" className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800" onClick={() => onSaveQuery?.(query.split("\n")[0] || "Query", query)}>Save query</button>
      </div>
      {saved.map(item => (
        <button id={"knowledge-dataview-saved-" + item.id} key={item.id} type="button" className="text-left text-[11px] text-zinc-400 hover:text-white" onClick={() => { setQuery(item.query); setRan(item.query); }}>{item.name}</button>
      ))}
      <div id="knowledge-dataview-results" className="min-h-0 flex-1 overflow-auto">
        <DataviewResults id="knowledge-dataview-table" result={result} onOpen={onOpen} />
      </div>
    </div>
  );
}

export function KnowledgeBasesView({ notes, onOpen, onChangeNote }: { notes: VaultNote[]; onOpen: Open; onChangeNote: (path: string, text: string) => void }) {
  const [folder, setFolder] = useState("");
  const [tag, setTag] = useState("");
  const [mode, setMode] = useState<"table" | "cards" | "board">("table");
  const keys = useMemo(() => [...new Set(notes.flatMap(note => Object.keys(note.frontmatter)))].slice(0, 6), [notes]);
  const rows = notes.filter(note => (!folder || note.path.startsWith(folder)) && (!tag || note.tags.includes(tag)));
  const groups = mode === "board" ? [...new Set(rows.map(note => String(note.frontmatter.status ?? "No status")))] : [];
  return (
    <div id="knowledge-bases-view" className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2">
      <div id="knowledge-bases-filters" className="flex flex-col gap-1">
        <input id="knowledge-bases-folder" value={folder} placeholder="Folder" className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-100 outline-none" onChange={event => setFolder(event.target.value)} />
        <input id="knowledge-bases-tag" value={tag} placeholder="Tag" className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-100 outline-none" onChange={event => setTag(event.target.value)} />
        <div id="knowledge-bases-modes" className="flex gap-1">
          {(["table", "cards", "board"] as const).map(item => (
            <button id={"knowledge-bases-mode-" + item} key={item} type="button" className={cn("rounded px-2 py-0.5 text-[11px]", mode === item ? "bg-zinc-800 text-white" : "text-zinc-400")} onClick={() => setMode(item)}>{item}</button>
          ))}
        </div>
      </div>
      {mode === "table" && (
        <table id="knowledge-bases-table" className="border-collapse text-[11px]">
          <thead id="knowledge-bases-head">
            <tr id="knowledge-bases-head-row">
              <th id="knowledge-bases-head-name" className="border border-zinc-800 px-1 py-0.5 text-left">Name</th>
              {keys.map(key => <th id={"knowledge-bases-head-" + key} key={key} className="border border-zinc-800 px-1 py-0.5 text-left">{key}</th>)}
            </tr>
          </thead>
          <tbody id="knowledge-bases-body">
            {rows.map((note, index) => (
              <tr id={"knowledge-bases-row-" + index} key={note.path}>
                <td id={"knowledge-bases-name-" + index} className="border border-zinc-800 px-1 py-0.5">
                  <button id={"knowledge-bases-open-" + index} type="button" className="text-sky-300 hover:underline" onClick={() => onOpen(note.absolute)}>{note.title}</button>
                </td>
                {keys.map(key => (
                  <td id={"knowledge-bases-cell-" + index + "-" + key} key={key} className="border border-zinc-800 px-1 py-0.5">
                    <input
                      id={"knowledge-bases-input-" + index + "-" + key}
                      defaultValue={formatPropertyValue(note.frontmatter[key] ?? "")}
                      className="w-full bg-transparent text-[11px] text-zinc-200 outline-none"
                      onBlur={event => onChangeNote(note.absolute, setNoteProperty(note.text, key, parsePropertyInput(noteProperties(note.frontmatter).find(item => item.key === key)?.kind ?? "text", event.target.value)))}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {mode === "cards" && rows.map((note, index) => (
        <button id={"knowledge-bases-card-" + index} key={note.path} type="button" className="rounded border border-zinc-800 p-2 text-left" onClick={() => onOpen(note.absolute)}>
          <span id={"knowledge-bases-card-title-" + index} className="block text-xs text-zinc-100">{note.title}</span>
          <span id={"knowledge-bases-card-meta-" + index} className="block text-[11px] text-zinc-500">{note.tags.map(tagName => "#" + tagName).join(" ")}</span>
        </button>
      ))}
      {mode === "board" && (
        <div id="knowledge-bases-board" className="flex gap-2 overflow-auto">
          {groups.map(group => (
            <div id={"knowledge-bases-board-" + group} key={group} className="w-36 shrink-0 rounded border border-zinc-800 p-2">
              <p id={"knowledge-bases-board-title-" + group} className="mb-1 text-[11px] text-zinc-400">{group}</p>
              {rows.filter(note => String(note.frontmatter.status ?? "No status") === group).map(note => (
                <button id={"knowledge-bases-board-note-" + note.path} key={note.path} type="button" className="mb-1 block w-full text-left text-xs text-sky-300" onClick={() => onOpen(note.absolute)}>{note.title}</button>
              ))}
            </div>
          ))}
        </div>
      )}
      {!rows.length && <p id="knowledge-bases-empty" className="text-xs text-zinc-500">No notes match this base.</p>}
    </div>
  );
}

export function KnowledgeTasksView({ notes, onOpen, onToggle }: { notes: VaultNote[]; onOpen: Open; onToggle: (note: VaultNote, line: number) => void }) {
  const [openOnly, setOpenOnly] = useState(true);
  const rows = notes.flatMap(note => note.tasks.filter(task => !openOnly || !task.done).map(task => ({ note, task })));
  return (
    <div id="knowledge-tasks-view" className="flex min-h-0 flex-1 flex-col overflow-auto p-2">
      <label id="knowledge-tasks-open-label" className="mb-2 flex items-center gap-2 text-[11px] text-zinc-400">
        <input id="knowledge-tasks-open" type="checkbox" checked={openOnly} onChange={event => setOpenOnly(event.target.checked)} />
        Open tasks only
      </label>
      {rows.map((row, index) => (
        <div id={"knowledge-task-" + index} key={row.note.path + row.task.line} className="flex items-start gap-2 py-1">
          <input id={"knowledge-task-check-" + index} type="checkbox" checked={row.task.done} onChange={() => onToggle(row.note, row.task.line)} />
          <button id={"knowledge-task-open-" + index} type="button" className="text-left text-xs text-zinc-200 hover:underline" onClick={() => onOpen(row.note.absolute)}>{row.task.text}</button>
          <span id={"knowledge-task-note-" + index} className="ml-auto truncate text-[11px] text-zinc-500">{row.note.title}</span>
        </div>
      ))}
      {!rows.length && <p id="knowledge-tasks-empty" className="text-xs text-zinc-500">No tasks in this vault.</p>}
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

export function KnowledgeRecoveryView({ items, onRestore }: { items: { name: string; path: string; stamp: number }[]; onRestore: (path: string) => void }) {
  return (
    <div id="knowledge-recovery-view" className="min-h-0 flex-1 overflow-auto p-2">
      {items.map((item, index) => (
        <div id={"knowledge-recovery-" + index} key={item.path} className="flex items-center justify-between gap-2 py-1">
          <span id={"knowledge-recovery-name-" + index} className="truncate text-xs text-zinc-300">{item.stamp ? new Date(item.stamp).toLocaleString() : item.name}</span>
          <button id={"knowledge-recovery-restore-" + index} type="button" className="text-[11px] text-sky-300 hover:underline" onClick={() => onRestore(item.path)}>Restore</button>
        </div>
      ))}
      {!items.length && <p id="knowledge-recovery-empty" className="text-xs text-zinc-500">No snapshots for this note yet.</p>}
    </div>
  );
}

export function KnowledgeHistoryView({ items, patch, onOpen }: { items: { hash: string; subject: string; date: string }[]; patch?: string; onOpen: (hash: string) => void }) {
  return (
    <div id="knowledge-history-view" className="min-h-0 flex-1 overflow-auto p-2">
      {items.map((item, index) => (
        <button id={"knowledge-history-" + index} key={item.hash} type="button" className="block w-full px-1 py-1 text-left text-xs text-zinc-300 hover:bg-zinc-800" onClick={() => onOpen(item.hash)}>
          <span id={"knowledge-history-subject-" + index} className="block truncate">{item.subject}</span>
          <span id={"knowledge-history-date-" + index} className="block text-[11px] text-zinc-500">{item.date}</span>
        </button>
      ))}
      {!items.length && <p id="knowledge-history-empty" className="text-xs text-zinc-500">No git history for this note.</p>}
      {patch && <pre id="knowledge-history-patch" className="mt-2 overflow-auto rounded border border-zinc-800 bg-zinc-950 p-2 font-mono text-[10px] text-zinc-400">{patch}</pre>}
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