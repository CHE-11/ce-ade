import { observeResize } from "../../../lib/observe-resize";
import { refreshedTop, searchIndex, searchWindow, type SearchSection } from "../../../lib/search-window";
import { searchResults, type FileHits } from "../../../lib/search-results";
import { listen } from "@tauri-apps/api/event";
import { CaseSensitive, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Ellipsis, FileText, List, ListTree, Loader2, Regex, Replace, ReplaceAll, TextSearch, WholeWord, X } from "lucide-react";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import type { Project } from "../../../../../types/git";
import type { FsChanged, SearchBatch, SearchHit, SearchOptions, SearchSummary } from "../../../../../types/workbench";
import { cn } from "../../../lib/cn";
import { documentsChangedOnDisk } from "../../../lib/monaco/documents";
import { openSavedProjectFile } from "../../../lib/open-project";
import { FileIcon } from "../../Editor/FileIcon";
import { TOOL_ICONS } from "../../tool-icons";
import { dirName, fileName, joinPath, projectKey, sameProject } from "../../../lib/paths";
import { buildSearchTree, filesInNode, folderKeys, type SearchTreeNode } from "../../../lib/search-tree";
import { useEditor } from "../../../lib/stores/editor";
import { useProjects, workspaceProjects } from "../../../lib/stores/projects";
import { domId, messageOf } from "../../../lib/tree";
import { cancelSearch, replaceInFiles, searchProjects, searchText } from "../../../lib/workbench-client";
import { cancelPathDrag, startPathDrag } from "../../../lib/path-drag";
import { readState, writeState } from "../../../lib/workspace-state";

type Props = {
  /** Open project. Null searches every saved project. */
  project: string | null;
  projects: Project[];
  /** Text to search for when the panel is opened from a selection. */
  seed: { text: string; nonce: number } | null;
  /** False while another tool on this side is showing. An all-projects search waits until Search is visible. */
  active: boolean;
  /** Prefixes field ids when a second search panel is open. */
  instance?: string;
  onOpenLocal?: (path: string, hit?: SearchHit) => void;
};

function fieldId(instance: string | undefined, id: string) {
  return instance ? `${instance}-${id}` : id;
}

type Saved = {
  query: string;
  replace: string;
  options: SearchOptions;
  showReplace: boolean;
  showDetails: boolean;
  showContext: boolean;
  asTree: boolean;
};

/** Characters of the match line kept before the hit in the compact row, so the match stays on screen. */
const COMPACT_LEAD = 16;
/** Horizontal inset. Matches the previous `pr-1.5` when spacing is 4px. */
const SEARCH_PAD = "calc(var(--search-spacing) * 1.5)";
/** File row under a project name. Matches the previous 16px indent when spacing is 4px. */
const SEARCH_FILE_INDENT = "calc(var(--search-spacing) * 1.5 + var(--search-indent))";
const searchIconStyle: CSSProperties = { width: "var(--search-icon-size)", height: "var(--search-icon-size)" };
/** Inputs use the result text size and sit a little taller than a result row. */
const searchFieldStyle: CSSProperties = {
  fontSize: "var(--search-text-size)",
  height: "calc(var(--search-text-size) + 12px)",
};
const searchLabelStyle: CSSProperties = { fontSize: "max(10px, calc(var(--search-text-size) - 1px))" };

/** A hit lines up with the file name, after the chevron and the file icon. */
function hitIndent(fileIndent: string) {
  return `calc(${fileIndent} + (var(--search-icon-size) + var(--search-spacing)) * 2)`;
}

function levelIndent(base: string, depth: number) {
  if (depth <= 0) return base;
  return `calc(${base} + ${depth} * (var(--search-icon-size) + var(--search-spacing)))`;
}

function searchRowStyle(paddingLeft: string, kind: "row" | "hit" | "detail" = "row"): CSSProperties {
  const detailed = kind === "detail";
  const gap = kind === "detail" ? "calc(var(--search-spacing) * 2)" : kind === "hit" ? "calc(var(--search-spacing) * 1.5)" : "var(--search-spacing)";
  return {
    height: detailed ? undefined : "var(--search-row-height)",
    minHeight: detailed ? "var(--search-row-height)" : undefined,
    alignItems: detailed ? "flex-start" : "center",
    gap,
    paddingRight: SEARCH_PAD,
    paddingLeft,
    paddingTop: detailed ? "var(--search-spacing)" : undefined,
    paddingBottom: detailed ? "var(--search-spacing)" : undefined,
    fontSize: "var(--search-text-size)",
  };
}

const DEFAULT_OPTIONS: SearchOptions = { regex: false, caseSensitive: false, wholeWord: false, include: "", exclude: "" };

// Search events and cancellation are shared across all native windows.
let nextToken = Math.floor(Math.random() * 2 ** 52) + 1;

function Highlighted({ id, hit, replacement }: { id: string; hit: SearchHit; replacement: string | null }) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  const preview = hit.preview;
  hit.ranges.forEach(([start, end], index) => {
    if (start > cursor) parts.push(preview.slice(cursor, start));
    parts.push(
      <span id={`${id}-match-${index}`} key={`m${index}`} className={cn("rounded-sm px-px", replacement !== null ? "bg-red-500/30 text-red-100 line-through" : "bg-amber-400/35 text-amber-50")}>
        {preview.slice(start, end)}
      </span>,
    );
    if (replacement !== null) {
      parts.push(
        <span id={`${id}-replacement-${index}`} key={`r${index}`} className="rounded-sm bg-emerald-500/25 text-emerald-200">
          {replacement}
        </span>,
      );
    }
    cursor = end;
  });
  if (cursor < preview.length) parts.push(preview.slice(cursor));
  return <>{parts}</>;
}

/** Compact rows keep a short lead so the match is visible. Detail mode shows the full preview window. */
function shownHit(hit: SearchHit, detailed: boolean): SearchHit {
  if (detailed) return hit;
  const first = hit.ranges[0];
  if (!first || first[0] <= COMPACT_LEAD) return hit;
  let start = first[0] - COMPACT_LEAD;
  const code = hit.preview.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start -= 1;
  const lead = "…";
  const shift = lead.length - start;
  const ranges = hit.ranges
    .filter(([, end]) => end > start)
    .map(([rangeStart, rangeEnd]): [number, number] => [Math.max(rangeStart, start) + shift, rangeEnd + shift]);
  return { ...hit, preview: lead + hit.preview.slice(start), ranges };
}

function dragSearchPath(event: PointerEvent<HTMLElement>, project: string, path: string, folder: boolean) {
  const panelId = event.currentTarget.closest<HTMLElement>("[data-search-panel]")?.dataset.searchPanel;
  if (!panelId) return;
  startPathDrag(event, { panelId, project, path, relativePath: path, folder, label: fileName(path) });
}

export function SearchPanel({ project: current, projects: defaults, seed, active, instance, onOpenLocal }: Props) {
  const panelId = fieldId(instance, "search-panel");
  const pickerId = useId();
  const picker = useRef<HTMLDivElement>(null);
  const projects = useProjects(state => state.projects);
  const available = useMemo(() => projects.filter(item => item.localPath), [projects]);
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const defaultScope = current ?? defaults.map(item => item.id).join("\0");
  const [previousScope, setPreviousScope] = useState(defaultScope);
  if (previousScope !== defaultScope) {
    setPreviousScope(defaultScope);
    setSelection(null);
  }
  const selected = useMemo(() => {
    if (selection) return available.filter(item => selection.has(item.id));
    if (current) return available.filter(item => sameProject(item.path, current));
    return defaults.filter(item => item.localPath);
  }, [selection, available, current, defaults]);
  // Only the current project can open relative hits directly in this editor.
  const project = current && (!selection || (selected.length === 1 && sameProject(selected[0].path, current))) ? current : null;
  const scope = project ?? selected.map(item => item.path).join("\0");
  useEffect(() => () => cancelPathDrag(panelId), [panelId, scope, active]);
  const saved = onOpenLocal ? null : readState<Saved | null>("search", null);
  const [query, setQuery] = useState(saved?.query ?? "");
  const [replacement, setReplacement] = useState(saved?.replace ?? "");
  const [options, setOptions] = useState<SearchOptions>({ ...DEFAULT_OPTIONS, ...(saved?.options ?? {}) });
  const [showReplace, setShowReplace] = useState(saved?.showReplace ?? false);
  const [showDetails, setShowDetails] = useState(saved?.showDetails ?? false);
  const [showContext, setShowContext] = useState(saved?.showContext ?? false);
  const [asTree, setAsTree] = useState(saved?.asTree ?? true);
  const [results, setResults] = useState<FileHits[]>([]);
  const [revision, setRevision] = useState(0);
  const [stream] = useState(() => searchResults(setResults));
  const debounce = useRef<number | undefined>(undefined);
  const [summary, setSummary] = useState<SearchSummary | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dismissed, setDismissed] = useState<Record<string, boolean>>({});
  const tokenRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (onOpenLocal) return;
    writeState("search", { query, replace: replacement, options, showReplace, showDetails, showContext, asTree } satisfies Saved);
  }, [query, replacement, options, showReplace, showDetails, showContext, asTree, onOpenLocal]);

  useEffect(() => {
    if (!active) return;
    let listening = true;
    const stop = listen<SearchBatch>("search-hit", (event) => {
      if (!listening || !tokenRef.current || event.payload.token !== tokenRef.current) return;
      stream.append(event.payload.hits, project);
    });
    return () => {
      listening = false;
      void stop.then((unlisten) => unlisten());
    };
  }, [active, project, stream]);

  useEffect(() => {
    if (!seed) return;
    if (seed.text) setQuery(seed.text);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [seed]);

  const refreshTimer = useRef<number | undefined>(undefined);
  const run = (refresh = false) => {
    if (!active) return;
    window.clearTimeout(refreshTimer.current);
    window.clearTimeout(debounce.current);
    const previous = tokenRef.current;
    if (previous) void cancelSearch(previous).catch(() => undefined);
    const text = query;
    stream.reset(refresh ? results : undefined);
    if (!refresh) {
      setResults([]);
      setSummary(null);
      setDismissed({});
      setCollapsed({});
    }
    setError(null);
    if (!text.trim()) {
      tokenRef.current = 0;
      setRunning(false);
      return;
    }
    if (options.regex) {
      try {
        new RegExp(text);
      } catch (caught) {
        tokenRef.current = 0;
        setRunning(false);
        setError(messageOf(caught));
        return;
      }
    }
    const roots = project ? null : selected.map((item) => item.path);
    if (!project && (roots?.length ?? 0) === 0) {
      tokenRef.current = 0;
      setRunning(false);
      return;
    }
    const token = nextToken++;
    tokenRef.current = token;
    setRunning(true);
    const task = project ? searchText(project, text, options, token) : searchProjects(roots ?? [], text, options, token);
    void task
      .then((result) => {
        if (tokenRef.current !== token) return;
        stream.flush();
        if (refresh) setRevision(value => value + 1);
        setSummary(result);
      })
      .catch((caught) => {
        if (tokenRef.current !== token) return;
        if (refresh) stream.reset();
        setError(messageOf(caught));
      })
      .finally(() => {
        if (tokenRef.current === token) {
          stream.flush();
          setRunning(false);
        }
      });
  };

  const lastSearch = useRef<string | null>(null);
  useEffect(() => {
    const identity = JSON.stringify([project, scope, query, options]);
    const resume = identity === lastSearch.current;
    if (!resume) setResults([]);
    if (!active) return;
    lastSearch.current = identity;
    setRunning(Boolean(query.trim()));
    debounce.current = window.setTimeout(() => run(resume), 280);
    return () => {
      window.clearTimeout(refreshTimer.current);
      window.clearTimeout(debounce.current);
      const token = tokenRef.current;
      tokenRef.current = 0;
      stream.reset();
      if (token) void cancelSearch(token).catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, options, scope, active, project, stream]);

  const files = useMemo(() => results.filter(file => !dismissed[file.key]), [results, dismissed]);

  const projectGroups = useMemo(() => {
    if (project) return null;
    const map = new Map<string, { project: string; name: string; files: FileHits[] }>();
    for (const file of files) {
      const group = map.get(file.project);
      if (group) group.files.push(file);
      else {
        const name = projects.find((item) => sameProject(item.path, file.project))?.name ?? fileName(file.project);
        map.set(file.project, { project: file.project, name, files: [file] });
      }
    }
    return [...map.values()];
  }, [files, project, projects]);

  const sections = useMemo(() => {
    const groups = projectGroups ?? [{ project: project ?? "", name: "", files }];
    return groups.map((group) => ({
      project: group.project,
      name: group.name,
      nodes: asTree
        ? buildSearchTree(group.files, group.project)
        : group.files.map((file): SearchTreeNode<FileHits> => ({ kind: "file", file, count: file.hits.length })),
    }));
  }, [asTree, files, project, projectGroups]);

  const matchCount = useMemo(() => files.reduce((total, file) => total + file.matches, 0), [files]);
  const treeFolders = useMemo(() => sections.flatMap(section => folderKeys(section.nodes)), [sections]);
  const allCollapsed = useMemo(() => files.every(file => collapsed[file.key]) && treeFolders.every(key => collapsed[key]),
    [files, collapsed, treeFolders]);
  const summaryText = () => {
    if (!project && !selected.length && projects.length) return "Select a project to search.";
    if (running && files.length === 0) return "Searching…";
    if (files.length === 0) return project || projects.length > 0 ? "No results." : "Add a project to search.";
    return `${matchCount.toLocaleString()} result${matchCount === 1 ? "" : "s"} in ${files.length.toLocaleString()} file${files.length === 1 ? "" : "s"}${summary?.truncated ? ". Showing the first results only." : ""}`;
  };

  const rerun = useRef(run);
  rerun.current = run;
  const watched = useRef(new Map<string, Set<string>>());
  useLayoutEffect(() => {
    const paths = new Map<string, Set<string>>();
    for (const file of results) {
      const root = projectKey(file.project);
      if (!paths.has(root)) paths.set(root, new Set());
      paths.get(root)!.add(projectKey(file.path));
    }
    watched.current = paths;
  }, [results]);

  useEffect(() => {
    if (!active || !query.trim()) return;
    let listening = true;
    const stop = listen<FsChanged>("fs-changed", ({ payload }) => {
      if (!listening || !tokenRef.current) return;
      const paths = watched.current.get(projectKey(payload.project));
      if (!paths || (!payload.overflow && !payload.paths.some(path => paths.has(projectKey(path))))) return;
      window.clearTimeout(refreshTimer.current);
      refreshTimer.current = window.setTimeout(() => rerun.current(true), 350);
    });
    return () => {
      listening = false;
      window.clearTimeout(refreshTimer.current);
      void stop.then(unlisten => unlisten());
    };
  }, [active, query, scope, project]);
  const replacePaths = async (targets: { project: string; path: string }[]) => {
    const searchToken = tokenRef.current;
    if (!searchToken || targets.length === 0 || !query) return;
    const editorProject = useEditor.getState().project;
    const workspaceRoots = editorProject ? workspaceProjects(editorProject) : null;
    const docs = useEditor.getState().docs;
    const dirty = targets.filter((target) => {
      const root = target.project || editorProject;
      const inWorkspace = root && workspaceRoots?.some((item) => sameProject(item.path, root));
      const path = inWorkspace ? joinPath(root, target.path) : target.path;
      return Boolean(editorProject && root && (sameProject(root, editorProject) || inWorkspace) && docs[path]?.dirty);
    });
    const writable = targets.filter((target) => !dirty.some((item) => item.path === target.path && item.project === target.project));
    if (writable.length === 0) {
      setNotice("Save or revert the open files first. Files with unsaved edits are skipped.");
      return;
    }
    const byRoot = new Map<string, string[]>();
    for (const target of writable) {
      const root = target.project || project;
      if (!root) continue;
      const list = byRoot.get(root) ?? [];
      list.push(target.path);
      byRoot.set(root, list);
    }
    try {
      let replacedFiles = 0;
      let replacements = 0;
      const failed: string[] = [];
      for (const [root, paths] of byRoot) {
        const result = await replaceInFiles(root, query, replacement, options, paths);
        replacedFiles += result.files;
        replacements += result.replacements;
        failed.push(...result.failed);
        if (editorProject && sameProject(editorProject, root)) await documentsChangedOnDisk(editorProject, paths);
        else if (editorProject && workspaceRoots?.some((item) => sameProject(item.path, root))) await documentsChangedOnDisk(editorProject, paths.map((path) => joinPath(root, path)));
      }
      const skipped = dirty.length > 0 ? ` Skipped ${dirty.length} file${dirty.length === 1 ? "" : "s"} with unsaved edits.` : "";
      const failedText = failed.length > 0 ? ` Could not write ${failed.join(", ")}.` : "";
      setNotice(`Replaced ${replacements} match${replacements === 1 ? "" : "es"} in ${replacedFiles} file${replacedFiles === 1 ? "" : "s"}.${skipped}${failedText}`);
      if (tokenRef.current === searchToken) rerun.current(true);
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const openSearchFile = (file: FileHits, preview: boolean, hit?: SearchHit) => {
    if (onOpenLocal) return onOpenLocal(file.path, hit);
    const first = hit?.ranges[0];
    const location = hit
      ? { preview, line: hit.line, column: hit.column, endColumn: first ? hit.column + (first[1] - first[0]) : undefined }
      : { preview };
    const editorProject = useEditor.getState().project;
    const sourceProject = file.project;
    if (!project && sourceProject && editorProject && workspaceProjects(editorProject)?.some((item) => sameProject(item.path, sourceProject))) {
      useEditor.getState().openFile(joinPath(file.project, file.path), location);
      return;
    }
    if (!project && file.project) {
      void openSavedProjectFile(file.project, file.path, location);
      return;
    }
    useEditor.getState().openFile(file.path, location);
  };
  const openSearchFileRef = useRef(openSearchFile);
  openSearchFileRef.current = openSearchFile;
  const replaceRef = useRef(replacePaths);
  replaceRef.current = replacePaths;
  const toggleResult = useCallback((key: string) => setCollapsed((current) => ({ ...current, [key]: !current[key] })), []);
  const dismissResult = useCallback((key: string) => setDismissed((current) => ({ ...current, [key]: true })), []);
  const dismissResults = useCallback((keys: string[]) => {
    setDismissed((current) => {
      const next = { ...current };
      for (const key of keys) next[key] = true;
      return next;
    });
  }, []);
  const openResult = useCallback((file: FileHits, preview: boolean, hit?: SearchHit) => openSearchFileRef.current(file, preview, hit), []);
  const replaceResults = useCallback((targets: { project: string; path: string }[]) => void replaceRef.current(targets), []);

  if (!active) return null;
  const toggle = (key: "regex" | "caseSensitive" | "wholeWord") => setOptions((current) => ({ ...current, [key]: !current[key] }));

  return (
    <div id="search-panel" data-search-panel={panelId} data-find-owner="" className="flex min-h-0 flex-1 flex-col">
      <div id="search-header" className="flex h-8 shrink-0 items-center gap-1 px-3">
        <span id="search-title" className="flex-1 text-[10px] font-semibold tracking-wide text-zinc-400 uppercase">
          {current || selection ? "Search" : "All projects"}
        </span>
        {!onOpenLocal && <><button id={pickerId + "-trigger"} type="button" popoverTarget={pickerId}
          aria-label={`Select projects to search, ${selected.length} selected`}
          title={selected.length ? `Search projects · ${selected.map(item => item.name).join(", ")}` : "Select projects"}
          className="flex h-6 items-center gap-1 rounded px-1 text-xs text-zinc-300 hover:bg-zinc-800 focus-visible:outline-sky-500"
          onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            const style = picker.current!.style;
            style.right = Math.max(4, Math.min(innerWidth - rect.right, innerWidth - 284)) + "px";
            const above = rect.top > innerHeight - rect.bottom;
            style.top = above ? "auto" : rect.bottom + 4 + "px";
            style.bottom = above ? innerHeight - rect.top + 4 + "px" : "auto";
            style.maxHeight = Math.min(360, Math.max(rect.top, innerHeight - rect.bottom) - 8) + "px";
          }}>
          <TOOL_ICONS.projects id={pickerId + "-projects"} size={14} aria-hidden />
          {!project && `(${selected.length})`}
          <ChevronDown id={pickerId + "-icon"} size={12} />
        </button>
        <div id={pickerId} ref={picker} popover="auto" role="group" aria-label="Projects to search"
          onToggle={event => {
            if (event.newState === "open") picker.current?.querySelector<HTMLInputElement>("input:enabled")?.focus();
          }}
          className="fixed inset-auto m-0 w-[280px] max-w-[96vw] overflow-auto rounded-lg border border-zinc-700 bg-zinc-900 p-1 text-xs text-zinc-200 shadow-xl select-none">
          <div id={pickerId + "-actions"} className="sticky -top-1 z-10 mb-1 flex gap-1 border-b border-zinc-800 bg-zinc-900 py-1">
            <button id={pickerId + "-select-all"} type="button" disabled={selected.length === available.length}
              onClick={() => setSelection(new Set(available.map(item => item.id)))}
              className="h-6 rounded px-2 hover:enabled:bg-zinc-800 focus-visible:outline-sky-500 disabled:text-zinc-500">
              Select all
            </button>
            <button id={pickerId + "-deselect-all"} type="button" disabled={!selected.length}
              onClick={() => setSelection(new Set())}
              className="h-6 rounded px-2 hover:enabled:bg-zinc-800 focus-visible:outline-sky-500 disabled:text-zinc-500">
              Deselect all
            </button>
          </div>
          {!projects.length && <p id={pickerId + "-empty"} className="p-2">Add a project to search.</p>}
          {projects.map(item => (
            <label id={domId(pickerId + "-row", item.id)} key={item.id} title={item.path}
              className={cn("flex items-center gap-2 rounded px-2 py-1.5 focus-within:bg-zinc-800",
                item.localPath ? "cursor-pointer hover:bg-zinc-800" : "opacity-60")}>
              <input id={domId(pickerId + "-check", item.id)} type="checkbox" disabled={!item.localPath}
                checked={selected.includes(item)} className="shrink-0 accent-sky-500"
                onChange={event => {
                  const next = new Set(selected.map(entry => entry.id));
                  if (event.target.checked) next.add(item.id);
                  else next.delete(item.id);
                  setSelection(next);
                }} />
              <span id={domId(pickerId + "-name", item.id)} className="min-w-0 truncate">
                {item.name}
                <span id={domId(pickerId + "-path", item.id)} className="block truncate text-[11px] text-zinc-400">
                  {item.localPath ? item.path : "Unavailable on this device"}
                </span>
              </span>
            </label>
          ))}
        </div></>}
        {running ? <Loader2 id="search-running" size={13} className="animate-spin text-zinc-500" /> : null}
      </div>
      <div id="search-form" className="flex shrink-0 gap-1 px-2 pb-2">
        {!onOpenLocal && <button
          id="search-toggle-replace"
          type="button"
          aria-label={showReplace ? "Hide replace" : "Show replace"}
          aria-expanded={showReplace}
          onClick={() => setShowReplace((current) => !current)}
          className="flex w-4 shrink-0 items-start justify-center pt-1.5 text-zinc-500 hover:text-zinc-200"
        >
          {showReplace ? <ChevronDown id="search-toggle-replace-icon" size={13} /> : <ChevronRight id="search-toggle-replace-icon" size={13} />}
        </button>}
        <div id="search-fields" className="flex min-w-0 flex-1 flex-col gap-1">
          <div id="search-query-box" className="flex items-center rounded border border-zinc-700 bg-zinc-950 focus-within:border-sky-500">
            <input
              id="search-query"
              data-find-input=""
              ref={inputRef}
              value={query}
              spellCheck={false}
              placeholder="Search"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") run();
              }}
              style={searchFieldStyle}
              className="min-w-0 flex-1 bg-transparent px-1.5 text-zinc-100 outline-none placeholder:text-zinc-600"
            />
            <OptionButton id="search-case" label="Match case" active={options.caseSensitive} onClick={() => toggle("caseSensitive")}>
              <CaseSensitive id="search-case-icon" size={12} />
            </OptionButton>
            <OptionButton id="search-word" label="Match whole word" active={options.wholeWord} onClick={() => toggle("wholeWord")}>
              <WholeWord id="search-word-icon" size={12} />
            </OptionButton>
            <OptionButton id="search-regex" label="Use regular expression" active={options.regex} onClick={() => toggle("regex")}>
              <Regex id="search-regex-icon" size={12} />
            </OptionButton>
          </div>
          {showReplace ? (
            <div id="search-replace-box" className="flex items-center rounded border border-zinc-700 bg-zinc-950 focus-within:border-sky-500">
              <input
                id="search-replace"
                value={replacement}
                spellCheck={false}
                placeholder="Replace"
                onChange={(event) => setReplacement(event.target.value)}
                style={searchFieldStyle}
                className="min-w-0 flex-1 bg-transparent px-1.5 text-zinc-100 outline-none placeholder:text-zinc-600"
              />
              <OptionButton
                id="search-replace-all"
                label="Replace all"
                active={false}
                disabled={!files.length}
                onClick={() => void replacePaths(files.map((file) => ({ project: file.project, path: file.path })))}
              >
                <ReplaceAll id="search-replace-all-icon" size={12} />
              </OptionButton>
            </div>
          ) : null}
          <div id="search-scope" className="flex items-center gap-1">
            <button
              id="search-toggle-details"
              type="button"
              aria-label="Toggle include and exclude"
              aria-expanded={showDetails}
              onClick={() => setShowDetails((current) => !current)}
              className="ml-auto rounded px-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <Ellipsis id="search-toggle-details-icon" size={14} />
            </button>
          </div>
          {showDetails ? (
            <div id="search-details" className="flex flex-col gap-1">
              <label id={fieldId(instance, "search-include-label")} style={searchLabelStyle} className="text-zinc-500" htmlFor={fieldId(instance, "search-include")}>
                Files to include
              </label>
              <input
                id={fieldId(instance, "search-include")}
                value={options.include}
                spellCheck={false}
                placeholder="e.g. src/**/*.ts, *.md"
                onChange={(event) => setOptions((current) => ({ ...current, include: event.target.value }))}
                style={searchFieldStyle}
                className="rounded border border-zinc-700 bg-zinc-950 px-1.5 text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500"
              />
              <label id={fieldId(instance, "search-exclude-label")} style={searchLabelStyle} className="text-zinc-500" htmlFor={fieldId(instance, "search-exclude")}>
                Files to exclude
              </label>
              <input
                id={fieldId(instance, "search-exclude")}
                value={options.exclude}
                spellCheck={false}
                placeholder="e.g. **/*.test.ts"
                onChange={(event) => setOptions((current) => ({ ...current, exclude: event.target.value }))}
                style={searchFieldStyle}
                className="rounded border border-zinc-700 bg-zinc-950 px-1.5 text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500"
              />
            </div>
          ) : null}
        </div>
      </div>
      {error ? (
        <p id="search-error" style={searchLabelStyle} className="mx-3 mb-2 rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-red-300">
          {error}
        </p>
      ) : null}
      {notice ? (
        <div id="search-notice" style={searchLabelStyle} className="mx-3 mb-2 flex items-start gap-2 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-300">
          <span id="search-notice-text" className="flex-1">
            {notice}
          </span>
          <button id="search-notice-close" type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="text-zinc-500 hover:text-zinc-200">
            <X id="search-notice-close-icon" size={12} />
          </button>
        </div>
      ) : null}
      {query.trim() && !error ? (
        <div id="search-summary-row" className="flex items-center gap-2 px-3 pb-1">
          <p id="search-summary" style={{ fontSize: "var(--search-text-size)" }} className="min-w-0 flex-1 truncate text-zinc-500">
            {summaryText()}
          </p>
          {files.length > 0 ? (
            <button
              id="search-toggle-context"
              type="button"
              title={showContext ? "Show less detail" : "Show more detail"}
              aria-label={showContext ? "Show less detail" : "Show more detail"}
              aria-pressed={showContext}
              onClick={() => setShowContext((current) => !current)}
              className={cn("flex size-4 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200", showContext && "bg-sky-500/20 text-sky-300 hover:bg-sky-500/30 hover:text-sky-200")}
            >
              <TextSearch id="search-toggle-context-icon" size={12} />
            </button>
          ) : null}
          {files.length > 0 ? (
            <button
              id="search-view-mode"
              type="button"
              title={asTree ? "View as list" : "View as tree"}
              aria-label={asTree ? "View as list" : "View as tree"}
              aria-pressed={asTree}
              onClick={() => setAsTree((current) => !current)}
              className="flex size-4 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            >
              {asTree ? <List id="search-view-mode-icon" size={12} /> : <ListTree id="search-view-mode-icon" size={12} />}
            </button>
          ) : null}
          {files.length > 0 ? (
            <button
              id="search-collapse-all"
              type="button"
              title={allCollapsed ? "Expand all" : "Collapse all"}
              aria-label={allCollapsed ? "Expand all" : "Collapse all"}
              onClick={() => {
                if (allCollapsed) {
                  setCollapsed({});
                  return;
                }
                const next: Record<string, boolean> = {};
                for (const file of files) next[file.key] = true;
                for (const key of treeFolders) next[key] = true;
                setCollapsed(next);
              }}
              className="flex size-4 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            >
              {allCollapsed ? <ChevronsUpDown id="search-collapse-all-icon" size={12} /> : <ChevronsDownUp id="search-collapse-all-icon" size={12} />}
            </button>
          ) : null}
        </div>
      ) : null}
      <SearchResults
        revision={revision}
        sections={sections}
        asTree={asTree}
        collapsed={collapsed}
        showReplace={showReplace}
        replacement={replacement}
        detailed={showContext}
        onToggle={toggleResult}
        onDismissFile={dismissResult}
        onDismissFiles={dismissResults}
        onReplaceFiles={replaceResults}
        onOpen={openResult}
      />
    </div>
  );
}

const SearchResults = memo(function SearchResults({
  revision,
  sections,
  asTree,
  collapsed,
  showReplace,
  replacement,
  detailed,
  onToggle,
  onDismissFile,
  onDismissFiles,
  onReplaceFiles,
  onOpen,
}: {
  revision: number;
  sections: SearchSection[];
  asTree: boolean;
  collapsed: Record<string, boolean>;
  showReplace: boolean;
  replacement: string;
  detailed: boolean;
  onToggle: (key: string) => void;
  onDismissFile: (key: string) => void;
  onDismissFiles: (keys: string[]) => void;
  onReplaceFiles: (targets: { project: string; path: string }[]) => void;
  onOpen: (file: FileHits, preview: boolean, hit?: SearchHit) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 600, row: 22 });
  const index = useMemo(() => searchIndex(sections, collapsed), [sections, collapsed]);
  const virtual = !detailed && index.count > 100;
  const previous = useRef({ index, revision });
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { index, revision };
    const el = root.current;
    if (!el || detailed || revision === before.revision) return;
    const row = probe.current?.getBoundingClientRect().height || viewport.row;
    el.scrollTop = refreshedTop(before.index, index, el.scrollTop, row);
    setViewport({ top: el.scrollTop, height: el.clientHeight, row });
  }, [index, revision, detailed, viewport.row]);
  useLayoutEffect(() => {
    const el = root.current;
    const ruler = probe.current;
    if (detailed || !el || !ruler) return;
    const measure = () => {
      const row = ruler.getBoundingClientRect().height;
      if (row && el.clientHeight) setViewport({ row, height: el.clientHeight, top: el.scrollTop });
    };
    measure();
    const stopRoot = observeResize(el, measure);
    const stopProbe = observeResize(ruler, measure);
    return () => { stopRoot(); stopProbe(); };
  }, [detailed]);
  const { start, end, blocks } = searchWindow(index, viewport.top, viewport.height, detailed ? 0 : viewport.row);
  return (
    <div id="search-results" ref={root} role="tree" aria-label="Search results"
      className="relative min-h-0 flex-1 overflow-auto pb-4"
      style={{ overflowAnchor: detailed ? "auto" : "none" }}
      onScroll={virtual ? event => {
        const top = event.currentTarget.scrollTop;
        setViewport(prev => Math.floor(prev.top / prev.row) === Math.floor(top / prev.row) ? prev : { ...prev, top });
      } : undefined}>
      {!detailed && <div id="search-row-probe" ref={probe} aria-hidden className="invisible absolute top-0 w-px" style={{ height: "var(--search-row-height)" }} />}
      {start > 0 && <div aria-hidden style={{ height: start * viewport.row }} />}
      {blocks.map(({ section, node, depth, start: offset }) => {
        if (!node) return (
          <div key={section.project} id={domId("search-project", section.project)} role="presentation">
            <div id={domId("search-project-row", section.project)} className="flex text-zinc-300" style={searchRowStyle(SEARCH_PAD)}>
              <span id={domId("search-project-name", section.project)} className="min-w-0 flex-1 truncate font-medium">
                {section.name}
              </span>
              <CountBadge id={domId("search-project-count", section.project)} count={section.nodes.reduce((total, node) => total + node.count, 0)} />
            </div>
          </div>
        );
        const indent = levelIndent(section.name ? SEARCH_FILE_INDENT : SEARCH_PAD, depth);
        if (node.kind === "folder") return (
          <SearchFolder key={node.key} node={node} depth={depth} indent={indent} collapsed={collapsed}
            showReplace={showReplace} onToggleFolder={onToggle} onDismissFiles={onDismissFiles} onReplaceFiles={onReplaceFiles} />
        );
        const file = node.file;
        return (
          <SearchFile key={file.key} file={file} collapsed={Boolean(collapsed[file.key])}
            depth={depth} header={offset >= start} first={Math.max(0, start - offset - 1)} last={end - offset - 1}
            showReplace={showReplace} replacement={replacement} detailed={detailed} indent={indent} showPath={!asTree}
            onToggle={() => onToggle(file.key)} onDismiss={() => onDismissFile(file.key)}
            onReplace={() => onReplaceFiles([{ project: file.project, path: file.path }])} onOpen={onOpen} />
        );
      })}
      {end < index.count && <div aria-hidden style={{ height: (index.count - end) * viewport.row }} />}
    </div>
  );
});

function SearchFolder({
  node, depth, indent, collapsed, showReplace, onToggleFolder, onDismissFiles, onReplaceFiles,
}: {
  node: Extract<SearchTreeNode<FileHits>, { kind: "folder" }>;
  depth: number;
  indent: string;
  collapsed: Record<string, boolean>;
  showReplace: boolean;
  onToggleFolder: (key: string) => void;
  onDismissFiles: (keys: string[]) => void;
  onReplaceFiles: (targets: { project: string; path: string }[]) => void;
}) {
  const open = !collapsed[node.key];
  const targets = () => filesInNode(node).map((file) => ({ project: file.project, path: file.path }));
  const dragFolder = (event: PointerEvent<HTMLElement>) => {
    const file = filesInNode(node)[0];
    if (file) dragSearchPath(event, file.project, node.path, true);
  };
  return (
    <div id={domId("search-folder", node.key)} role="treeitem" aria-level={depth + 1} aria-expanded={open}>
      <div
        id={domId("search-folder-row", node.key)}
        onPointerDown={dragFolder}
        onClick={() => onToggleFolder(node.key)}
        className="group flex cursor-pointer select-none hover:bg-zinc-800/60"
        style={searchRowStyle(indent)}
      >
        {open ? (
          <ChevronDown id={domId("search-folder-chevron", node.key)} size={12} className="shrink-0 text-zinc-500" style={searchIconStyle} />
        ) : (
          <ChevronRight id={domId("search-folder-chevron", node.key)} size={12} className="shrink-0 text-zinc-500" style={searchIconStyle} />
        )}
        <SearchGlyph id={domId("search-folder-icon", node.key)} path={node.path} folder open={open} />
        <span id={domId("search-folder-name", node.key)} className="min-w-0 flex-1 truncate text-zinc-300">
          {node.label}
        </span>
        {showReplace ? (
          <button
            id={domId("search-folder-replace", node.key)}
            type="button"
            title="Replace in this folder"
            aria-label="Replace in this folder"
            onClick={(event) => {
              event.stopPropagation();
              onReplaceFiles(targets());
            }}
            className="hidden rounded p-0.5 text-zinc-400 group-hover:block hover:bg-zinc-700 hover:text-zinc-100"
          >
            <Replace id={domId("search-folder-replace-icon", node.key)} size={12} className="shrink-0" style={searchIconStyle} />
          </button>
        ) : null}
        <button
          id={domId("search-folder-dismiss", node.key)}
          type="button"
          title="Dismiss"
          aria-label="Dismiss"
          onClick={(event) => {
            event.stopPropagation();
            onDismissFiles(filesInNode(node).map((file) => file.key));
          }}
          className="hidden rounded p-0.5 text-zinc-400 group-hover:block hover:bg-zinc-700 hover:text-zinc-100"
        >
          <X id={domId("search-folder-dismiss-icon", node.key)} size={12} className="shrink-0" style={searchIconStyle} />
        </button>
        <CountBadge id={domId("search-folder-count", node.key)} count={node.count} />
      </div>
    </div>
  );
}

function SearchFile({
  depth, header, first, last,
  file,
  collapsed,
  showReplace,
  replacement,
  detailed,
  indent,
  showPath,
  onToggle,
  onDismiss,
  onReplace,
  onOpen,
}: {
  depth: number;
  header: boolean;
  first: number;
  last: number;
  file: FileHits;
  collapsed: boolean;
  showReplace: boolean;
  replacement: string;
  detailed: boolean;
  indent: string;
  showPath: boolean;
  onToggle: () => void;
  onDismiss: () => void;
  onReplace: () => void;
  onOpen: (file: FileHits, preview: boolean, hit?: SearchHit) => void;
}) {
  const path = file.path;
  const directory = dirName(path);
  const dragFile = (event: PointerEvent<HTMLElement>) => dragSearchPath(event, file.project, path, false);
  const dragFolder = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    dragSearchPath(event, file.project, directory, true);
  };
  return (
    <div id={domId("search-file", file.key)} role="treeitem" aria-level={depth + 1} aria-expanded={!collapsed}>
      {header && <div
        id={domId("search-file-row", file.key)}
        onPointerDown={dragFile}
        onClick={onToggle}
        className="group flex cursor-pointer select-none hover:bg-zinc-800/60"
        style={searchRowStyle(indent)}
      >
        {collapsed ? (
          <ChevronRight id={domId("search-file-chevron", file.key)} size={12} className="shrink-0 text-zinc-500" style={searchIconStyle} />
        ) : (
          <ChevronDown id={domId("search-file-chevron", file.key)} size={12} className="shrink-0 text-zinc-500" style={searchIconStyle} />
        )}
        <SearchGlyph id={domId("search-file-icon", file.key)} path={path} />
        <span id={domId("search-file-name", file.key)} className={cn("min-w-0 truncate text-zinc-300", showPath && "max-w-[60%]")}>
          {fileName(path)}
        </span>
        <button
          id={domId("search-file-open", file.key)}
          type="button"
          title="Open file"
          aria-label={`Open ${fileName(path)}`}
          onClick={(event) => {
            event.stopPropagation();
            onOpen(file, false);
          }}
          className="pointer-events-none shrink-0 rounded p-0.5 text-zinc-400 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-zinc-700 hover:text-zinc-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
        >
          <FileText id={domId("search-file-open-icon", file.key)} aria-hidden="true" size={12} style={searchIconStyle} />
        </button>
        {showPath && directory ? (
          <span
            id={domId("search-file-dir", file.key)}
            dir="rtl"
            onPointerDown={dragFolder}
            className="min-w-0 flex-1 truncate text-left text-[0.9em] text-zinc-500"
          >
            {`\u202D${directory}\u202C`}
          </span>
        ) : (
          <span id={domId("search-file-dir", file.key)} className="min-w-0 flex-1" />
        )}
        {showReplace ? (
          <button
            id={domId("search-file-replace", file.key)}
            type="button"
            title="Replace in this file"
            aria-label="Replace in this file"
            onClick={(event) => {
              event.stopPropagation();
              onReplace();
            }}
            className="hidden rounded p-0.5 text-zinc-400 group-hover:block hover:bg-zinc-700 hover:text-zinc-100"
          >
            <Replace id={domId("search-file-replace-icon", file.key)} size={12} className="shrink-0" style={searchIconStyle} />
          </button>
        ) : null}
        <button
          id={domId("search-file-dismiss", file.key)}
          type="button"
          title="Dismiss"
          aria-label="Dismiss"
          onClick={(event) => {
            event.stopPropagation();
            onDismiss();
          }}
          className="hidden rounded p-0.5 text-zinc-400 group-hover:block hover:bg-zinc-700 hover:text-zinc-100"
        >
          <X id={domId("search-file-dismiss-icon", file.key)} size={12} className="shrink-0" style={searchIconStyle} />
        </button>
        <CountBadge id={domId("search-file-count", file.key)} count={file.hits.length} />
      </div>}
      {!collapsed
        ? file.hits.slice(first, last).map((hit, localIndex) => {
            const index = first + localIndex;
            const id = domId("search-hit", `${file.key}:${hit.line}:${hit.column}:${index}`);
            const shown = shownHit(hit, detailed);
            return (
              <button
                id={id}
                key={`${hit.line}:${hit.column}:${index}`}
                type="button"
                role="treeitem"
                aria-level={depth + 2}
                onPointerDown={dragFile}
                onClick={() => onOpen(file, true, hit)}
                onDoubleClick={() => onOpen(file, false, hit)}
                className="flex w-full text-left hover:bg-zinc-800/60"
                style={searchRowStyle(hitIndent(indent), detailed ? "detail" : "hit")}
                title={`${path}:${hit.line}:${hit.column}`}
              >
                <span
                  id={`${id}-text`}
                  className={cn("min-w-0 flex-1 font-mono text-zinc-300", detailed ? "text-[1.1em] whitespace-pre-wrap break-words" : "truncate whitespace-pre")}
                >
                  <Highlighted id={id} hit={shown} replacement={showReplace && replacement !== "" ? replacement : null} />
                </span>
                {detailed ? (
                  <span id={`${id}-line`} className="shrink-0 pt-0.5 text-[0.9em] text-zinc-500 tabular-nums">
                    {hit.line}:{hit.column}
                  </span>
                ) : null}
              </button>
            );
          })
        : null}
    </div>
  );
}

function SearchGlyph({ id, path, folder, open }: { id: string; path: string; folder?: boolean; open?: boolean }) {
  return (
    <span id={`${id}-frame`} className="inline-flex shrink-0 items-center justify-center" style={searchIconStyle}>
      <FileIcon id={id} path={path} folder={folder} open={open} size={12} className="size-full" />
    </span>
  );
}

function CountBadge({ id, count }: { id: string; count: number }) {
  return (
    <span
      id={id}
      className="flex h-[1.25em] min-w-[1.25em] shrink-0 items-center justify-center rounded-full bg-amber-400/15 px-[0.35em] text-[0.8em] leading-none font-medium text-amber-300 tabular-nums"
    >
      {count}
    </span>
  );
}

function OptionButton({ id, label, active, disabled, onClick, children }: { id: string; label: string; active: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "mr-0.5 flex size-4 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40",
        active && "bg-sky-500/20 text-sky-300 hover:bg-sky-500/30 hover:text-sky-200",
      )}
    >
      {children}
    </button>
  );
}
