import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Copy, FileJson, Folder, FolderOpen, List, ListTree, Plus, RefreshCw, Search, X } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { cn } from "../../../lib/cn";
import { addEndpointerConfig, configPath, openEndpoint } from "../../../lib/Endpointer";
import { refreshEndpointer, useEndpointer } from "../../../lib/stores/endpointer";
import { fileName, filePath, projectKey } from "../../../lib/paths";
import { activeTabOf, useEditor } from "../../../lib/stores/editor";
import { allFolderKeys, displayRows, endpointRows, groupRows, searchRows, sortedRows, type Sort } from "./rows";

const methodColors: Record<string, string> = {
  GET: "text-emerald-400",
  POST: "text-sky-400",
  PUT: "text-amber-400",
  PATCH: "text-violet-400",
  DELETE: "text-rose-400",
};

export const EndpointerPanel = memo(function EndpointerPanel() {
  const { indexes, loading } = useEndpointer();
  const [error, setError] = useState("");
  const [tree, setTree] = useState(false);
  const [query, setQuery] = useState("");
  const [currentOnly, setCurrentOnly] = useState(false);
  const activeFile = useEditor(state => {
    const tab = activeTabOf(state);
    return state.project && tab?.kind === "file" ? projectKey(filePath(state.project, tab.path)) : null;
  });
  const [normalFolders, setNormalFolders] = useState(() => new Set<string>());
  const [searchFolders, setSearchFolders] = useState(() => new Set<string>());
  const collapsed = query.trim() || currentOnly ? searchFolders : normalFolders;
  const setCollapsed = query.trim() || currentOnly ? setSearchFolders : setNormalFolders;
  function changeSearch(value: string) {
    setQuery(value);
    setSearchFolders(new Set());
  }
  const viewTitle = tree ? "Show list view" : "Show tree view";
  const ViewIcon = tree ? List : ListTree;
  const [selection, setSelection] = useState<{ side: "backend" | "frontend"; file: string | null }>();
  const [sort, setSort] = useState<Sort>({ column: "endpoint", descending: false });
  const items = useMemo(() => endpointRows(indexes.flatMap(index => index.endpoints),
    item => activeFile === projectKey(filePath(item.root, item.path))), [indexes, activeFile]);
  const groups = useMemo(() => groupRows(items, currentOnly), [items, currentOnly]);
  const side = selection?.file === activeFile ? selection.side : groups.preferred;
  const filtered = useMemo(() => ({
    backend: searchRows(groups.backend, query),
    frontend: searchRows(groups.frontend, query),
  }), [groups, query]);
  const rows = useMemo(() => sortedRows(filtered[side], sort), [filtered, side, sort]);
  const entries = useMemo(() => displayRows(rows, tree, collapsed), [rows, tree, collapsed]);
  const countLabel = side === "backend" ? "Calls" : "Routes";
  const configured = indexes.some(index => !index.missing && !index.message);

  return (
    <section id="endpointer-panel" className="flex h-full min-h-0 min-w-0 flex-col text-xs text-zinc-300">
      <header id="endpointer-header" className="flex h-9 shrink-0 items-center justify-between px-3">
        <h2 id="endpointer-title" className="mr-auto text-[11px] font-semibold tracking-wide uppercase">Endpointer</h2>
        <button id="endpointer-view-mode" title={viewTitle} aria-label={viewTitle} onClick={() => setTree(!tree)}
          className="mr-1 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">
          <ViewIcon id="endpointer-view-icon" size={14} />
        </button>
        <button id="endpointer-refresh" title="Refresh Endpointer" aria-label="Refresh Endpointer" disabled={loading}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          onClick={() => { setError(""); refreshEndpointer(); }}>
          <RefreshCw id="endpointer-refresh-icon" size={14} className={cn(loading && "animate-spin")} />
        </button>
      </header>
      {error && <p id="endpointer-error" role="alert" className="break-words px-3 py-2 text-red-400">{error}</p>}
      {configured || items.length > 0 ? (
        <>
          <div id="endpointer-views" className="flex shrink-0 border-b border-zinc-800">
            {(["backend", "frontend"] as const).map(key => (
              <button id={`endpointer-${key}`} key={key} aria-pressed={side === key} onClick={() => setSelection({ side: key, file: activeFile })}
                className="flex flex-1 items-center justify-center gap-1.5 border-b-2 border-transparent py-2 text-zinc-400 hover:text-zinc-100 aria-pressed:border-sky-400 aria-pressed:text-zinc-100">
                {key === "backend" ? "Backend" : "Frontend"}
                <span id={`endpointer-${key}-count`} className="rounded bg-zinc-800 px-1 text-[10px] tabular-nums">{filtered[key].length}</span>
              </button>
            ))}
          </div>
          <div id="endpointer-toolbar" className="flex shrink-0 items-center gap-1 px-2 py-1.5">
            <div id="endpointer-search-box" className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded border border-zinc-700 bg-zinc-950/50 px-1.5 focus-within:border-sky-500">
              <Search id="endpointer-search-icon" size={13} className="shrink-0 text-zinc-400" />
              <input id="endpointer-search" value={query} placeholder="Search endpoints" aria-label="Search endpoints by method, route or file"
                className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-zinc-500"
                onChange={event => changeSearch(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Escape" && query) {
                    event.stopPropagation();
                    changeSearch("");
                  }
                }} />
              {query && (
                <button id="endpointer-clear" aria-label="Clear search" title="Clear search" className="text-zinc-400 hover:text-zinc-100"
                  onMouseDown={event => event.preventDefault()} onClick={() => changeSearch("")}>
                  <X id="endpointer-clear-icon" size={13} />
                </button>
              )}
            </div>
            {tree && (
              <>
                <button id="endpointer-collapse-all" title="Collapse all" aria-label="Collapse all"
                  disabled={!entries.some(entry => "children" in entry && !collapsed.has(entry.key))}
                  className="rounded p-1 hover:bg-zinc-800 disabled:opacity-40" onClick={() => setCollapsed(allFolderKeys(rows))}>
                  <ChevronsDownUp id="endpointer-collapse-icon" size={15} />
                </button>
                <button id="endpointer-expand-all" title="Expand all" aria-label="Expand all"
                  disabled={!entries.some(entry => "children" in entry && collapsed.has(entry.key))}
                  className="rounded p-1 hover:bg-zinc-800 disabled:opacity-40" onClick={() => setCollapsed(new Set())}>
                  <ChevronsUpDown id="endpointer-expand-icon" size={15} />
                </button>
              </>
            )}
          </div>
          <label id="endpointer-current-label" className="flex shrink-0 cursor-pointer items-center gap-2 px-3 pb-1.5 text-zinc-400 hover:text-zinc-200">
            <input id="endpointer-current-only" type="checkbox" checked={currentOnly} className="size-3.5 accent-sky-500"
              onChange={event => {
                setCurrentOnly(event.target.checked);
                setSelection(undefined);
                setSearchFolders(new Set());
              }} />
            Current file only
          </label>
          <div id="endpointer-results" key={side + tree + query + (currentOnly ? activeFile : "")} className="min-h-0 flex-1 overflow-auto">
            {rows.length ? (
              <table id="endpointer-table" aria-label={side === "backend" ? "Backend routes" : "Frontend calls"}
                className="w-full min-w-56 table-fixed border-separate border-spacing-0 text-left">
                <thead id="endpointer-columns" className="sticky top-0 z-10 bg-chrome">
                  <tr id="endpointer-headings">
                    {(["method", "endpoint", "matches"] as const).map(column => {
                      const active = sort.column === column;
                      const Icon = !active ? ArrowUpDown : sort.descending ? ArrowDown : ArrowUp;
                      const id = "endpointer-sort-" + column;
                      return (
                        <th id={id} key={column} scope="col" aria-sort={active ? (sort.descending ? "descending" : "ascending") : "none"}
                          className={cn("border-b border-zinc-800 p-0", column === "method" && "w-[68px]", column === "matches" && "w-16")}>
                          <button id={id + "-button"} className={cn("flex w-full items-center gap-1 py-2 text-[11px] font-medium hover:text-zinc-100",
                            column === "method" && "pl-2", column === "matches" && "justify-end pr-2", active ? "text-zinc-200" : "text-zinc-400")}
                            onClick={() => setSort({ column, descending: active ? !sort.descending : column === "matches" })}>
                            {column === "method" ? "Method" : column === "endpoint" ? "Endpoint" : countLabel}
                            <Icon id={id + "-icon"} size={11} aria-hidden />
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody id="endpointer-body">
                  {entries.map((entry, i) => {
                    const id = "endpointer-row-" + i;
                    const indent = Math.min(entry.depth, 6) * 10;
                    if ("children" in entry) {
                      const closed = collapsed.has(entry.key);
                      const Icon = closed ? Folder : FolderOpen;
                      return (
                        <tr id={id} key={entry.key}>
                          <td id={id + "-folder"} colSpan={3} className="p-0">
                            <button id={id + "-toggle"} title={entry.key} aria-expanded={!closed}
                              className="flex w-full items-center gap-1.5 py-1 pr-3 text-left hover:bg-zinc-800/60"
                              style={{ paddingLeft: 8 + indent }}
                              onClick={() => setCollapsed(previous => {
                                const next = new Set(previous);
                                if (next.has(entry.key)) next.delete(entry.key);
                                else next.add(entry.key);
                                return next;
                              })}>
                              <ChevronRight id={id + "-arrow"} size={12} className={cn("shrink-0 text-zinc-400", !closed && "rotate-90")} />
                              <Icon id={id + "-icon"} size={14} className="shrink-0 text-sky-400" />
                              <span id={id + "-name"} className="truncate font-mono">{entry.name}</span>
                              <span id={id + "-size"} className="text-[10px] tabular-nums text-zinc-400">{entry.count}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    }
                    const { method, endpoint, matches, root, path, line, label, current } = entry.row;
                    const source = (indexes.length > 1 ? fileName(root) + "/" : "") + path + ":" + line;
                    return (
                      <tr id={id} key={id} aria-current={current ? "location" : undefined}
                        className={cn("group", current ? "bg-sky-500/15 shadow-[inset_2px_0_0_var(--color-sky-400)] hover:bg-sky-500/25" : "hover:bg-zinc-800/60 focus-within:bg-zinc-800/60")}>
                        <td id={id + "-method"} className={cn("pl-2 font-mono text-[11px] font-semibold", methodColors[method])}>{method}</td>
                        <td id={id + "-detail"} className="p-0">
                          <button id={id + "-open"} className="flex w-full items-center gap-1.5 py-1.5 text-left" title={label + "\n" + source}
                            aria-label={`${label}, line ${line}`} style={{ paddingLeft: `min(${indent}px, 25%)` }}
                            onClick={() => openEndpoint(root, path, line)}>
                            <span id={id + "-path"} className={cn("truncate font-mono group-hover:text-sky-300", current ? "text-sky-300" : "text-zinc-200")}>{entry.name}</span>
                            <span id={id + "-line"} className="shrink-0 text-[11px] tabular-nums text-zinc-400">L{line}</span>
                          </button>
                        </td>
                        <td id={id + "-matches"} className="pr-3">
                          <div id={id + "-actions"} className="flex items-center justify-between">
                            <button id={id + "-copy"} title="Copy endpoint" aria-label={`Copy ${endpoint}`}
                              className="rounded p-1 opacity-0 group-hover:opacity-100 hover:bg-zinc-700 focus:opacity-100"
                              onClick={() => void navigator.clipboard.writeText(endpoint).catch(reason => setError(String(reason)))}>
                              <Copy id={id + "-copy-icon"} size={13} />
                            </button>
                            <span id={id + "-count"} title={!matches && side === "frontend" ? "No matching route" : countLabel}
                              className={cn("tabular-nums", !matches && side === "frontend" && "text-amber-400")}>{matches}</span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : currentOnly && !activeFile ? (
              <p id="endpointer-open-file" className="px-3 py-4 text-zinc-400">Open a file to see its endpoints.</p>
            ) : query.trim() || currentOnly ? (
              <p id="endpointer-no-results" className="px-3 py-4 text-zinc-400">No matching {side === "backend" ? "backend routes" : "frontend calls"}.</p>
            ) : (
              <p id="endpointer-help" className="px-3 py-4 leading-5 text-zinc-400">
                No {side === "backend" ? "backend routes" : "frontend calls"} found. Insert a template from the editor’s context menu, save, then refresh.
              </p>
            )}
          </div>
        </>
      ) : (
        <p id="endpointer-empty" className="px-3 py-3 leading-5 text-zinc-400">
          {loading ? "Indexing…" : !indexes.length ? "Open a project to index endpoints." :
            indexes.some(index => index.missing) ? "Add .ce-ade/endpointer.json to link frontend calls to backend routes." : "Check your Endpointer configuration."}
        </p>
      )}
      <footer id="endpointer-projects" className="max-h-[40%] overflow-auto border-t border-zinc-800">
        {indexes.map(({ root, missing, message }, i) => {
          const Icon = missing ? Plus : FileJson;
          return (
            <div id={`endpointer-project-${i}`} key={root} className="px-2 py-1">
              <button id={`endpointer-config-${i}`} title={root + "/" + configPath}
                className={cn("flex w-full items-center gap-2 rounded p-1 text-left hover:bg-zinc-800 hover:text-zinc-100", missing ? "text-sky-400" : "text-zinc-400")}
                onClick={() => {
                  setError("");
                  if (missing) void addEndpointerConfig(root).catch(reason => setError(String(reason)));
                  else openEndpoint(root);
                }}>
                <Icon id={`endpointer-config-icon-${i}`} size={13} className="shrink-0" />
                <span id={`endpointer-config-label-${i}`} className="truncate">
                  {indexes.length > 1 && fileName(root) + " · "}{missing ? "Add" : "Edit"} endpointer.json
                </span>
              </button>
              {message && <p id={`endpointer-message-${i}`} className="break-words p-1 text-amber-300">{message}</p>}
            </div>
          );
        })}
      </footer>
    </section>
  );
});
