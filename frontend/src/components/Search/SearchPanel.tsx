import { listen } from "@tauri-apps/api/event";
import { CaseSensitive, ChevronDown, ChevronRight, Ellipsis, Loader2, Regex, Replace, ReplaceAll, TextSearch, WholeWord, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import type { Project } from "../../../../types/git";
import type { SearchBatch, SearchHit, SearchOptions, SearchSummary } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { documentsChangedOnDisk } from "../../lib/monaco/documents";
import { openSavedProjectFile } from "../../lib/open-project";
import { dirName, fileName, joinPath, sameProject } from "../../lib/paths";
import { useEditor } from "../../lib/stores/editor";
import { ALL_PROJECTS_ID, useProjects } from "../../lib/stores/projects";
import { domId, messageOf } from "../../lib/tree";
import { cancelSearch, replaceInFiles, searchProjects, searchText } from "../../lib/workbench-client";
import { endPathDrag, writePathDrag } from "../../lib/workbench-drag";
import { readState, writeState } from "../../lib/workspace-state";
import { FileIcon } from "../Editor/FileIcon";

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

type FileHits = { key: string; project: string; path: string; hits: SearchHit[] };

function fileKey(hit: SearchHit) {
  return hit.project ? `${hit.project}\0${hit.path}` : hit.path;
}

type Saved = { query: string; replace: string; options: SearchOptions; showReplace: boolean; showDetails: boolean; showContext: boolean };

/** Characters of the match line kept before the hit in the compact row, so the match stays on screen. */
const COMPACT_LEAD = 16;

const DEFAULT_OPTIONS: SearchOptions = { regex: false, caseSensitive: false, wholeWord: false, include: "", exclude: "" };

let nextToken = 1;

function Highlighted({ id, hit, replacement }: { id: string; hit: SearchHit; replacement: string | null }) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  const preview = hit.preview;
  hit.ranges.forEach(([start, end], index) => {
    if (start > cursor) parts.push(preview.slice(cursor, start));
    parts.push(
      <span id={`${id}-match-${index}`} key={`m${index}`} className={cn("rounded-sm", replacement !== null ? "bg-red-500/25 text-red-200 line-through" : "bg-amber-400/25 text-amber-100")}>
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
    writeState("search", { query, replace: replacement, options, showReplace, showDetails, showContext } satisfies Saved);
  }, [query, replacement, options, showReplace, showDetails, showContext]);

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
      const key = fileKey(hit);
      if (dismissed[key]) continue;
      const existing = map.get(key);
      if (existing) existing.hits.push(hit);
      else map.set(key, { key, project: hit.project ?? project ?? "", path: hit.path, hits: [hit] });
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

  const matchCount = files.reduce((total, file) => total + file.hits.reduce((sum, hit) => sum + Math.max(1, hit.ranges.length), 0), 0);

  const replacePaths = async (targets: { project: string; path: string }[]) => {
    if (targets.length === 0 || !query) return;
    const editorProject = useEditor.getState().project;
    const docs = useEditor.getState().docs;
    const dirty = targets.filter((target) => {
      const root = target.project || editorProject;
      const path = useProjects.getState().activeId === ALL_PROJECTS_ID && root ? joinPath(root, target.path) : target.path;
      return Boolean(editorProject && root && (sameProject(root, editorProject) || useProjects.getState().activeId === ALL_PROJECTS_ID) && docs[path]?.dirty);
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
        else if (editorProject && useProjects.getState().activeId === ALL_PROJECTS_ID) await documentsChangedOnDisk(editorProject, paths.map((path) => joinPath(root, path)));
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
    if (!project && file.project && useProjects.getState().activeId === ALL_PROJECTS_ID) {
      useEditor.getState().openFile(joinPath(file.project, file.path), location);
      return;
    }
    if (!project && file.project) {
      void openSavedProjectFile(file.project, file.path, location);
      return;
    }
    useEditor.getState().openFile(file.path, location);
  };

  const toggle = (key: "regex" | "caseSensitive" | "wholeWord") => setOptions((current) => ({ ...current, [key]: !current[key] }));

  return (
    <div id="search-panel" data-find-owner="" className="flex min-h-0 flex-1 flex-col">
      <div id="search-header" className="flex h-8 shrink-0 items-center gap-1 px-3">
        <span id="search-title" className="flex-1 text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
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
              className="h-6 min-w-0 flex-1 bg-transparent px-1.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-600"
            />
            <OptionButton id="search-case" label="Match case" active={options.caseSensitive} onClick={() => toggle("caseSensitive")}>
              <CaseSensitive size={14} />
            </OptionButton>
            <OptionButton id="search-word" label="Match whole word" active={options.wholeWord} onClick={() => toggle("wholeWord")}>
              <WholeWord size={14} />
            </OptionButton>
            <OptionButton id="search-regex" label="Use regular expression" active={options.regex} onClick={() => toggle("regex")}>
              <Regex size={13} />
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
                className="h-6 min-w-0 flex-1 bg-transparent px-1.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-600"
              />
              <OptionButton
                id="search-replace-all"
                label="Replace all"
                active={false}
                disabled={files.length === 0}
                onClick={() => void replacePaths(files.map((file) => ({ project: file.project, path: file.path })))}
              >
                <ReplaceAll size={14} />
              </OptionButton>
            </div>
          ) : null}
          <button
            id="search-toggle-details"
            type="button"
            aria-label="Toggle include and exclude"
            aria-expanded={showDetails}
            onClick={() => setShowDetails((current) => !current)}
            className="self-end rounded px-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Ellipsis id="search-toggle-details-icon" size={14} />
          </button>
          {showDetails ? (
            <div id="search-details" className="flex flex-col gap-1">
              <label id={fieldId(instance, "search-include-label")} className="text-[10px] text-zinc-500" htmlFor={fieldId(instance, "search-include")}>
                Files to include
              </label>
              <input
                id={fieldId(instance, "search-include")}
                value={options.include}
                spellCheck={false}
                placeholder="e.g. src/**/*.ts, *.md"
                onChange={(event) => setOptions((current) => ({ ...current, include: event.target.value }))}
                className="h-6 rounded border border-zinc-700 bg-zinc-950 px-1.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500"
              />
              <label id={fieldId(instance, "search-exclude-label")} className="text-[10px] text-zinc-500" htmlFor={fieldId(instance, "search-exclude")}>
                Files to exclude
              </label>
              <input
                id={fieldId(instance, "search-exclude")}
                value={options.exclude}
                spellCheck={false}
                placeholder="e.g. **/*.test.ts"
                onChange={(event) => setOptions((current) => ({ ...current, exclude: event.target.value }))}
                className="h-6 rounded border border-zinc-700 bg-zinc-950 px-1.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500"
              />
            </div>
          ) : null}
        </div>
      </div>
      {error ? (
        <p id="search-error" className="mx-3 mb-2 rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-xs text-red-300">
          {error}
        </p>
      ) : null}
      {notice ? (
        <div id="search-notice" className="mx-3 mb-2 flex items-start gap-2 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-300">
          <span id="search-notice-text" className="flex-1">
            {notice}
          </span>
          <button id="search-notice-close" type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="text-zinc-500 hover:text-zinc-200">
            <X id="search-notice-close-icon" size={12} />
          </button>
        </div>
      ) : null}
      {query.trim() && !error ? (
        <p id="search-summary" className="px-3 pb-1 text-[11px] text-zinc-500">
          {running && files.length === 0
            ? "Searching…"
            : files.length === 0
              ? project || projects.length > 0
                ? "No results."
                : "Add a project to search."
              : `${matchCount.toLocaleString()} result${matchCount === 1 ? "" : "s"} in ${files.length.toLocaleString()} file${files.length === 1 ? "" : "s"}${summary?.truncated ? ". Showing the first results only." : ""}`}
        </p>
      ) : null}
      <div id="search-results" role="tree" aria-label="Search results" className="min-h-0 flex-1 overflow-auto pb-4">
        {projectGroups
          ? projectGroups.map((group) => (
              <div id={domId("search-project", group.project)} key={group.project} role="group">
                <div id={domId("search-project-row", group.project)} className="flex h-[18px] items-center gap-1 pr-1.5 pl-1.5 text-[11px] text-zinc-300">
                  <span id={domId("search-project-name", group.project)} className="min-w-0 flex-1 truncate font-medium">
                    {group.name}
                  </span>
                  <span id={domId("search-project-count", group.project)} className="shrink-0 text-[10px] text-zinc-600 tabular-nums">
                    {group.files.length}
                  </span>
                </div>
                {group.files.map((file) => (
                  <SearchFile
                    key={file.key}
                    file={file}
                    collapsed={Boolean(collapsed[file.key])}
                    showReplace={showReplace}
                    replacement={replacement}
                    detailed={showContext}
                    indent={16}
                    onToggle={() => setCollapsed((current) => ({ ...current, [file.key]: !current[file.key] }))}
                    onDismiss={() => setDismissed((current) => ({ ...current, [file.key]: true }))}
                    onReplace={() => void replacePaths([{ project: file.project, path: file.path }])}
                    onOpen={openHit}
                  />
                ))}
              </div>
            ))
          : files.map((file) => (
              <SearchFile
                key={file.key}
                file={file}
                collapsed={Boolean(collapsed[file.key])}
                showReplace={showReplace}
                replacement={replacement}
                detailed={showContext}
                indent={6}
                onToggle={() => setCollapsed((current) => ({ ...current, [file.key]: !current[file.key] }))}
                onDismiss={() => setDismissed((current) => ({ ...current, [file.key]: true }))}
                onReplace={() => void replacePaths([{ project: file.project, path: file.path }])}
                onOpen={openHit}
              />
            ))}
      </div>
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
  indent: number;
  onToggle: () => void;
  onDismiss: () => void;
  onReplace: () => void;
  onOpen: (file: FileHits, hit: SearchHit, preview: boolean) => void;
}) {
  const path = file.path;
  const directory = dirName(path);
  const dragFile = (event: DragEvent) => {
    writePathDrag(event.dataTransfer, path, false);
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
    writePathDrag(event.dataTransfer, directory, true);
  };
  return (
    <div id={domId("search-file", file.key)} role="treeitem" aria-expanded={!collapsed}>
      <div
        id={domId("search-file-row", file.key)}
        draggable
        onDragStart={dragFileRow}
        onDragEnd={() => endPathDrag()}
        onClick={onToggle}
        className="group flex h-[18px] cursor-pointer items-center gap-1 pr-1.5 text-[11px] select-none hover:bg-zinc-800/60"
        style={{ paddingLeft: indent }}
        title={path}
      >
        {collapsed ? (
          <ChevronRight id={domId("search-file-chevron", file.key)} size={12} className="shrink-0 text-zinc-500" />
        ) : (
          <ChevronDown id={domId("search-file-chevron", file.key)} size={12} className="shrink-0 text-zinc-500" />
        )}
        <FileIcon id={domId("search-file-icon", file.key)} path={path} size={12} />
        <span id={domId("search-file-name", file.key)} className="shrink-0 text-zinc-200">
          {fileName(path)}
        </span>
        <span
          id={domId("search-file-dir", file.key)}
          draggable={Boolean(directory)}
          onDragStart={directory ? dragFolder : undefined}
          onDragEnd={directory ? () => endPathDrag() : undefined}
          className="min-w-0 flex-1 truncate text-[10px] text-zinc-600"
          title={directory ? directory : undefined}
        >
          {directory}
        </span>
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
            <Replace id={domId("search-file-replace-icon", file.key)} size={12} />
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
          <X id={domId("search-file-dismiss-icon", file.key)} size={12} />
        </button>
        <span id={domId("search-file-count", file.key)} className="shrink-0 rounded-full bg-zinc-800 px-1 text-[10px] leading-4 text-zinc-400 tabular-nums">
          {file.hits.length}
        </span>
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
                className={cn("flex w-full pr-1.5 text-left hover:bg-zinc-800/60", detailed ? "items-start gap-2 py-1" : "h-[18px] items-center gap-1.5")}
                style={{ paddingLeft: indent + 22 }}
                title={`${path}:${hit.line}:${hit.column}`}
              >
                <span
                  id={`${id}-text`}
                  className={cn("min-w-0 flex-1 font-mono text-zinc-400", detailed ? "text-xs whitespace-pre-wrap break-words" : "truncate text-[11px] whitespace-pre")}
                >
                  <Highlighted id={id} hit={shown} replacement={showReplace && replacement !== "" ? replacement : null} />
                </span>
                <span id={`${id}-line`} className={cn("shrink-0 text-[10px] text-zinc-600 tabular-nums", detailed && "pt-0.5")}>
                  {detailed ? `${hit.line}:${hit.column}` : hit.line}
                </span>
              </button>
            );
          })
        : null}
    </div>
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
        "mr-0.5 flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40",
        active && "bg-sky-500/20 text-sky-300 hover:bg-sky-500/30 hover:text-sky-200",
      )}
    >
      {children}
    </button>
  );
}
