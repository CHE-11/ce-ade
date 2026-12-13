import { listen } from "@tauri-apps/api/event";
import { CaseSensitive, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Ellipsis, List, ListTree, Loader2, Regex, Replace, ReplaceAll, TextSearch, WholeWord, X } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import type { Project } from "../../../../types/git";
import type { SearchBatch, SearchHit, SearchOptions, SearchSummary } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { documentsChangedOnDisk } from "../../lib/monaco/documents";
import { openSavedProjectFile } from "../../lib/open-project";
import { FileIcon } from "../Editor/FileIcon";
import { dirName, fileName, joinPath, sameProject } from "../../lib/paths";
import { buildSearchTree, filesInNode, folderKeys, type SearchTreeNode } from "../../lib/search-tree";
import { useEditor } from "../../lib/stores/editor";
import { workspaceProjects } from "../../lib/stores/projects";
import { domId, messageOf } from "../../lib/tree";
import { cancelSearch, replaceInFiles, searchProjects, searchText } from "../../lib/workbench-client";
import { endPathDrag, writePathDrag } from "../../lib/workbench-drag";
import { readState, writeState } from "../../lib/workspace-state";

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
};

function fieldId(instance: string | undefined, id: string) {
  return instance ? `${instance}-${id}` : id;
}

type FileHits = {
  key: string;
  project: string;
  path: string;
  hits: SearchHit[];
};

function fileKey(hit: SearchHit) {
  return hit.project ? `${hit.project}\0${hit.path}` : hit.path;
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

let nextToken = 1;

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

export function SearchPanel({ project, projects, seed, active, instance }: Props) {
  const scope = project ?? projects.map((item) => item.path).join("\0");
  const saved = readState<Saved | null>("search", null);
  const [query, setQuery] = useState(saved?.query ?? "");
  const [replacement, setReplacement] = useState(saved?.replace ?? "");
  const [options, setOptions] = useState<SearchOptions>({ ...DEFAULT_OPTIONS, ...(saved?.options ?? {}) });
  const [showReplace, setShowReplace] = useState(saved?.showReplace ?? false);
  const [showDetails, setShowDetails] = useState(saved?.showDetails ?? false);
  const [showContext, setShowContext] = useState(saved?.showContext ?? false);
  const [asTree, setAsTree] = useState(saved?.asTree ?? true);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [summary, setSummary] = useState<SearchSummary | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dismissed, setDismissed] = useState<Record<string, boolean>>({});
  const tokenRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    writeState("search", { query, replace: replacement, options, showReplace, showDetails, showContext, asTree } satisfies Saved);
  }, [query, replacement, options, showReplace, showDetails, showContext, asTree]);

  useEffect(() => {
    const stop = listen<SearchBatch>("search-hit", (event) => {
      if (event.payload.token !== tokenRef.current) return;
      setHits((current) => [...current, ...event.payload.hits]);
    });
    return () => {
      void stop.then((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    if (!seed) return;
    if (seed.text) setQuery(seed.text);
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
  }, [seed]);

  const run = () => {
    const previous = tokenRef.current;
    if (previous) void cancelSearch(previous).catch(() => undefined);
    const text = query;
    setHits([]);
    setSummary(null);
    setError(null);
    setDismissed({});
    setCollapsed({});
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
    const roots = project ? null : projects.map((item) => item.path);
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
        if (tokenRef.current === token) setSummary(result);
      })
      .catch((caught) => {
        if (tokenRef.current === token) setError(messageOf(caught));
      })
      .finally(() => {
        if (tokenRef.current === token) setRunning(false);
      });
  };

  useEffect(() => {
    if (!project && !active) return;
    const timer = window.setTimeout(run, 280);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, options, scope, active, project]);

  useEffect(
    () => () => {
      if (tokenRef.current) void cancelSearch(tokenRef.current).catch(() => undefined);
    },
    [],
  );

  const files = useMemo(() => {
    const map = new Map<string, FileHits>();
    for (const hit of hits) {
      const root = hit.project ?? project ?? "";
      const key = fileKey(hit);
      if (dismissed[key]) continue;
      const existing = map.get(key);
      if (existing) existing.hits.push(hit);
      else map.set(key, { key, project: root, path: hit.path, hits: [hit] });
    }
    return [...map.values()];
  }, [hits, dismissed, project]);

  const projectGroups = useMemo(() => {
    if (project) return null;
    const map = new Map<string, { project: string; name: string; files: FileHits[] }>();
    for (const file of files) {
      const name = projects.find((item) => sameProject(item.path, file.project))?.name ?? fileName(file.project);
      const group = map.get(file.project);
      if (group) group.files.push(file);
      else map.set(file.project, { project: file.project, name, files: [file] });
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

  const matchCount = files.reduce((total, file) => total + file.hits.reduce((sum, hit) => sum + Math.max(1, hit.ranges.length), 0), 0);
  const treeFolders = sections.flatMap((section) => folderKeys(section.nodes));
  const allCollapsed = files.every((file) => collapsed[file.key]) && treeFolders.every((key) => collapsed[key]);
  const summaryText = () => {
    if (running && files.length === 0) return "Searching…";
    if (files.length === 0) return project || projects.length > 0 ? "No results." : "Add a project to search.";
    return `${matchCount.toLocaleString()} result${matchCount === 1 ? "" : "s"} in ${files.length.toLocaleString()} file${files.length === 1 ? "" : "s"}${summary?.truncated ? ". Showing the first results only." : ""}`;
  };

  const replacePaths = async (targets: { project: string; path: string }[]) => {
    if (targets.length === 0 || !query) return;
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
      run();
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const openHit = (file: FileHits, hit: SearchHit, preview: boolean) => {
    const first = hit.ranges[0];
    const location = { preview, line: hit.line, column: hit.column, endColumn: first ? hit.column + (first[1] - first[0]) : undefined };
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
  const openHitRef = useRef(openHit);
  openHitRef.current = openHit;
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
  const openResult = useCallback((file: FileHits, hit: SearchHit, preview: boolean) => openHitRef.current(file, hit, preview), []);
  const replaceResults = useCallback((targets: { project: string; path: string }[]) => void replaceRef.current(targets), []);

  const toggle = (key: "regex" | "caseSensitive" | "wholeWord") => setOptions((current) => ({ ...current, [key]: !current[key] }));

  return (
    <div id="search-panel" data-find-owner="" className="flex min-h-0 flex-1 flex-col">
      <div id="search-header" className="flex h-8 shrink-0 items-center gap-1 px-3">
        <span id="search-title" className="flex-1 text-[10px] font-semibold tracking-wide text-zinc-400 uppercase">
          {project ? "Search" : "All projects"}
        </span>
        <button
          id="search-toggle-context"
          type="button"
          title={showContext ? "Show less detail" : "Show more detail"}
          aria-label={showContext ? "Show less detail" : "Show more detail"}
          aria-pressed={showContext}
          onClick={() => setShowContext((current) => !current)}
          className={cn("flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200", showContext && "bg-sky-500/20 text-sky-300 hover:bg-sky-500/30 hover:text-sky-200")}
        >
          <TextSearch id="search-toggle-context-icon" size={13} />
        </button>
        {running ? <Loader2 id="search-running" size={13} className="animate-spin text-zinc-500" /> : null}
      </div>
      <div id="search-form" className="flex shrink-0 gap-1 px-2 pb-2">
        <button
          id="search-toggle-replace"
          type="button"
          aria-label={showReplace ? "Hide replace" : "Show replace"}
          aria-expanded={showReplace}
          onClick={() => setShowReplace((current) => !current)}
          className="flex w-4 shrink-0 items-start justify-center pt-1.5 text-zinc-500 hover:text-zinc-200"
        >
          {showReplace ? <ChevronDown id="search-toggle-replace-icon" size={13} /> : <ChevronRight id="search-toggle-replace-icon" size={13} />}
        </button>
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
                disabled={files.filter((file) => file.hits.length > 0).length === 0}
                onClick={() => void replacePaths(files.filter((file) => file.hits.length > 0).map((file) => ({ project: file.project, path: file.path })))}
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
          {files.some((file) => file.hits.length > 0) ? (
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
  sections: { project: string; name: string; nodes: SearchTreeNode<FileHits>[] }[];
  asTree: boolean;
  collapsed: Record<string, boolean>;
  showReplace: boolean;
  replacement: string;
  detailed: boolean;
  onToggle: (key: string) => void;
  onDismissFile: (key: string) => void;
  onDismissFiles: (keys: string[]) => void;
  onReplaceFiles: (targets: { project: string; path: string }[]) => void;
  onOpen: (file: FileHits, hit: SearchHit, preview: boolean) => void;
}) {
  return (
    <div id="search-results" role="tree" aria-label="Search results" className="min-h-0 flex-1 overflow-auto pb-4">
      {sections.map((section) => (
        <div id={section.name ? domId("search-project", section.project) : "search-results-root"} key={section.project || "root"} role="group">
          {section.name ? (
            <div id={domId("search-project-row", section.project)} className="flex text-zinc-300" style={searchRowStyle(SEARCH_PAD)}>
              <span id={domId("search-project-name", section.project)} className="min-w-0 flex-1 truncate font-medium">
                {section.name}
              </span>
              <CountBadge id={domId("search-project-count", section.project)} count={section.nodes.reduce((total, node) => total + node.count, 0)} />
            </div>
          ) : null}
          <SearchBranch
            nodes={section.nodes}
            depth={0}
            base={section.name ? SEARCH_FILE_INDENT : SEARCH_PAD}
            showPath={!asTree}
            collapsed={collapsed}
            showReplace={showReplace}
            replacement={replacement}
            detailed={detailed}
            onToggleFile={onToggle}
            onToggleFolder={onToggle}
            onDismissFile={onDismissFile}
            onDismissFiles={onDismissFiles}
            onReplaceFiles={onReplaceFiles}
            onOpen={onOpen}
          />
        </div>
      ))}
    </div>
  );
});

function SearchBranch({
  nodes,
  depth,
  base,
  showPath,
  collapsed,
  showReplace,
  replacement,
  detailed,
  onToggleFile,
  onToggleFolder,
  onDismissFile,
  onDismissFiles,
  onReplaceFiles,
  onOpen,
}: {
  nodes: SearchTreeNode<FileHits>[];
  depth: number;
  base: string;
  showPath: boolean;
  collapsed: Record<string, boolean>;
  showReplace: boolean;
  replacement: string;
  detailed: boolean;
  onToggleFile: (key: string) => void;
  onToggleFolder: (key: string) => void;
  onDismissFile: (key: string) => void;
  onDismissFiles: (keys: string[]) => void;
  onReplaceFiles: (targets: { project: string; path: string }[]) => void;
  onOpen: (file: FileHits, hit: SearchHit, preview: boolean) => void;
}) {
  const indent = levelIndent(base, depth);
  return nodes.map((node) =>
    node.kind === "file" ? (
      <SearchFile
        key={node.file.key}
        file={node.file}
        collapsed={Boolean(collapsed[node.file.key])}
        showReplace={showReplace}
        replacement={replacement}
        detailed={detailed}
        indent={indent}
        showPath={showPath}
        onToggle={() => onToggleFile(node.file.key)}
        onDismiss={() => onDismissFile(node.file.key)}
        onReplace={() => onReplaceFiles([{ project: node.file.project, path: node.file.path }])}
        onOpen={onOpen}
      />
    ) : (
      <SearchFolder
        key={node.key}
        node={node}
        depth={depth}
        base={base}
        collapsed={collapsed}
        showReplace={showReplace}
        replacement={replacement}
        detailed={detailed}
        onToggleFile={onToggleFile}
        onToggleFolder={onToggleFolder}
        onDismissFile={onDismissFile}
        onDismissFiles={onDismissFiles}
        onReplaceFiles={onReplaceFiles}
        onOpen={onOpen}
      />
    ),
  );
}

function SearchFolder({
  node,
  depth,
  base,
  collapsed,
  showReplace,
  replacement,
  detailed,
  onToggleFile,
  onToggleFolder,
  onDismissFile,
  onDismissFiles,
  onReplaceFiles,
  onOpen,
}: {
  node: Extract<SearchTreeNode<FileHits>, { kind: "folder" }>;
  depth: number;
  base: string;
  collapsed: Record<string, boolean>;
  showReplace: boolean;
  replacement: string;
  detailed: boolean;
  onToggleFile: (key: string) => void;
  onToggleFolder: (key: string) => void;
  onDismissFile: (key: string) => void;
  onDismissFiles: (keys: string[]) => void;
  onReplaceFiles: (targets: { project: string; path: string }[]) => void;
  onOpen: (file: FileHits, hit: SearchHit, preview: boolean) => void;
}) {
  const open = !collapsed[node.key];
  const targets = () => filesInNode(node).map((file) => ({ project: file.project, path: file.path }));
  const dragFolder = (event: DragEvent) => {
    if ((event.target as HTMLElement).closest("button")) {
      event.preventDefault();
      return;
    }
    writePathDrag(event.dataTransfer, node.path, true, filesInNode(node)[0]?.project);
  };
  return (
    <div id={domId("search-folder", node.key)} role="treeitem" aria-expanded={open}>
      <div
        id={domId("search-folder-row", node.key)}
        draggable
        onDragStart={dragFolder}
        onDragEnd={() => endPathDrag()}
        onClick={() => onToggleFolder(node.key)}
        className="group flex cursor-pointer select-none hover:bg-zinc-800/60"
        style={searchRowStyle(levelIndent(base, depth))}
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
      {open ? (
        <SearchBranch
          nodes={node.children}
          depth={depth + 1}
          base={base}
          showPath={false}
          collapsed={collapsed}
          showReplace={showReplace}
          replacement={replacement}
          detailed={detailed}
          onToggleFile={onToggleFile}
          onToggleFolder={onToggleFolder}
          onDismissFile={onDismissFile}
          onDismissFiles={onDismissFiles}
          onReplaceFiles={onReplaceFiles}
          onOpen={onOpen}
        />
      ) : null}
    </div>
  );
}

function SearchFile({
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
  onOpen: (file: FileHits, hit: SearchHit, preview: boolean) => void;
}) {
  const path = file.path;
  const directory = dirName(path);
  const dragFile = (event: DragEvent) => {
    writePathDrag(event.dataTransfer, path, false, file.project);
  };
  const dragFileRow = (event: DragEvent) => {
    if ((event.target as HTMLElement).closest("button")) {
      event.preventDefault();
      return;
    }
    dragFile(event);
  };
  const dragFolder = (event: DragEvent) => {
    event.stopPropagation();
    writePathDrag(event.dataTransfer, directory, true, file.project);
  };
  return (
    <div id={domId("search-file", file.key)} role="treeitem" aria-expanded={!collapsed}>
      <div
        id={domId("search-file-row", file.key)}
        draggable
        onDragStart={dragFileRow}
        onDragEnd={() => endPathDrag()}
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
        <span id={domId("search-file-name", file.key)} className={cn("truncate text-zinc-300", showPath ? "max-w-[60%] shrink-0" : "min-w-0 flex-1")}>
          {fileName(path)}
        </span>
        {showPath && directory ? (
          <span
            id={domId("search-file-dir", file.key)}
            dir="rtl"
            draggable
            onDragStart={dragFolder}
            onDragEnd={() => endPathDrag()}
            className="min-w-0 flex-1 truncate text-left text-[0.9em] text-zinc-500"
          >
            {`\u202D${directory}\u202C`}
          </span>
        ) : showPath ? (
          <span id={domId("search-file-dir", file.key)} className="min-w-0 flex-1" />
        ) : null}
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
      </div>
      {!collapsed
        ? file.hits.map((hit, index) => {
            const id = domId("search-hit", `${file.key}:${hit.line}:${hit.column}:${index}`);
            const shown = shownHit(hit, detailed);
            return (
              <button
                id={id}
                key={`${hit.line}:${hit.column}:${index}`}
                type="button"
                role="treeitem"
                draggable
                onDragStart={dragFile}
                onDragEnd={() => endPathDrag()}
                onClick={() => onOpen(file, hit, true)}
                onDoubleClick={() => onOpen(file, hit, false)}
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
