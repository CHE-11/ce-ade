import { listen } from "@tauri-apps/api/event";
import { CaseSensitive, ChevronDown, ChevronRight, Ellipsis, Loader2, Regex, Replace, ReplaceAll, WholeWord, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SearchBatch, SearchHit, SearchOptions, SearchSummary } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { documentsChangedOnDisk } from "../../lib/monaco/documents";
import { dirName, fileName } from "../../lib/paths";
import { useEditor } from "../../lib/stores/editor";
import { domId, messageOf } from "../../lib/tree";
import { cancelSearch, replaceInFiles, searchText } from "../../lib/workbench-client";
import { readState, writeState } from "../../lib/workspace-state";
import { FileIcon } from "../Editor/FileIcon";

type Props = {
  project: string;
  /** Text to search for when the panel is opened from a selection. */
  seed: { text: string; nonce: number } | null;
};

type Saved = { query: string; replace: string; options: SearchOptions; showReplace: boolean; showDetails: boolean };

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

export function SearchPanel({ project, seed }: Props) {
  const saved = readState<Saved | null>("search", null);
  const [query, setQuery] = useState(saved?.query ?? "");
  const [replacement, setReplacement] = useState(saved?.replace ?? "");
  const [options, setOptions] = useState<SearchOptions>({ ...DEFAULT_OPTIONS, ...(saved?.options ?? {}) });
  const [showReplace, setShowReplace] = useState(saved?.showReplace ?? false);
  const [showDetails, setShowDetails] = useState(saved?.showDetails ?? false);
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
    writeState("search", { query, replace: replacement, options, showReplace, showDetails } satisfies Saved);
  }, [query, replacement, options, showReplace, showDetails]);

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
    const token = nextToken++;
    tokenRef.current = token;
    setRunning(true);
    void searchText(project, text, options, token)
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
    const timer = window.setTimeout(run, 280);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, options, project]);

  useEffect(
    () => () => {
      if (tokenRef.current) void cancelSearch(tokenRef.current).catch(() => undefined);
    },
    [],
  );

  const groups = useMemo(() => {
    const map = new Map<string, SearchHit[]>();
    for (const hit of hits) {
      if (dismissed[hit.path]) continue;
      const list = map.get(hit.path);
      if (list) list.push(hit);
      else map.set(hit.path, [hit]);
    }
    return [...map.entries()];
  }, [hits, dismissed]);

  const matchCount = groups.reduce((total, [, list]) => total + list.reduce((sum, hit) => sum + Math.max(1, hit.ranges.length), 0), 0);

  const replacePaths = async (paths: string[]) => {
    if (paths.length === 0 || !query) return;
    const docs = useEditor.getState().docs;
    const dirty = paths.filter((path) => docs[path]?.dirty);
    const targets = paths.filter((path) => !docs[path]?.dirty);
    if (targets.length === 0) {
      setNotice("Save or revert the open files first. Files with unsaved edits are skipped.");
      return;
    }
    try {
      const result = await replaceInFiles(project, query, replacement, options, targets);
      await documentsChangedOnDisk(project, targets);
      const skipped = dirty.length > 0 ? ` Skipped ${dirty.length} file${dirty.length === 1 ? "" : "s"} with unsaved edits.` : "";
      const failed = result.failed.length > 0 ? ` Could not write ${result.failed.join(", ")}.` : "";
      setNotice(`Replaced ${result.replacements} match${result.replacements === 1 ? "" : "es"} in ${result.files} file${result.files === 1 ? "" : "s"}.${skipped}${failed}`);
      run();
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const toggle = (key: "regex" | "caseSensitive" | "wholeWord") => setOptions((current) => ({ ...current, [key]: !current[key] }));

  return (
    <div id="search-panel" className="flex min-h-0 flex-1 flex-col">
      <div id="search-header" className="flex h-8 shrink-0 items-center px-3">
        <span id="search-title" className="flex-1 text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          Search
        </span>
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
                disabled={groups.length === 0}
                onClick={() => void replacePaths(groups.map(([path]) => path))}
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
              <label id="search-include-label" className="text-[10px] text-zinc-500" htmlFor="search-include">
                Files to include
              </label>
              <input
                id="search-include"
                value={options.include}
                spellCheck={false}
                placeholder="e.g. src/**/*.ts, *.md"
                onChange={(event) => setOptions((current) => ({ ...current, include: event.target.value }))}
                className="h-6 rounded border border-zinc-700 bg-zinc-950 px-1.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500"
              />
              <label id="search-exclude-label" className="text-[10px] text-zinc-500" htmlFor="search-exclude">
                Files to exclude
              </label>
              <input
                id="search-exclude"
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
          {running && groups.length === 0
            ? "Searching…"
            : groups.length === 0
              ? "No results."
              : `${matchCount.toLocaleString()} result${matchCount === 1 ? "" : "s"} in ${groups.length.toLocaleString()} file${groups.length === 1 ? "" : "s"}${summary?.truncated ? ". Showing the first results only." : ""}`}
        </p>
      ) : null}
      <div id="search-results" role="tree" aria-label="Search results" className="min-h-0 flex-1 overflow-auto pb-4">
        {groups.map(([path, list]) => {
          const isCollapsed = collapsed[path];
          return (
            <div id={domId("search-file", path)} key={path} role="treeitem" aria-expanded={!isCollapsed}>
              <div
                id={domId("search-file-row", path)}
                onClick={() => setCollapsed((current) => ({ ...current, [path]: !current[path] }))}
                className="group flex h-[22px] cursor-pointer items-center gap-1 pr-2 pl-2 text-xs hover:bg-zinc-800/60"
                title={path}
              >
                {isCollapsed ? (
                  <ChevronRight id={domId("search-file-chevron", path)} size={13} className="shrink-0 text-zinc-500" />
                ) : (
                  <ChevronDown id={domId("search-file-chevron", path)} size={13} className="shrink-0 text-zinc-500" />
                )}
                <FileIcon id={domId("search-file-icon", path)} path={path} />
                <span id={domId("search-file-name", path)} className="shrink-0 text-zinc-200">
                  {fileName(path)}
                </span>
                <span id={domId("search-file-dir", path)} className="min-w-0 flex-1 truncate text-[11px] text-zinc-600">
                  {dirName(path)}
                </span>
                {showReplace ? (
                  <button
                    id={domId("search-file-replace", path)}
                    type="button"
                    title="Replace in this file"
                    aria-label="Replace in this file"
                    onClick={(event) => {
                      event.stopPropagation();
                      void replacePaths([path]);
                    }}
                    className="hidden rounded p-0.5 text-zinc-400 group-hover:block hover:bg-zinc-700 hover:text-zinc-100"
                  >
                    <Replace id={domId("search-file-replace-icon", path)} size={12} />
                  </button>
                ) : null}
                <button
                  id={domId("search-file-dismiss", path)}
                  type="button"
                  title="Dismiss"
                  aria-label="Dismiss"
                  onClick={(event) => {
                    event.stopPropagation();
                    setDismissed((current) => ({ ...current, [path]: true }));
                  }}
                  className="hidden rounded p-0.5 text-zinc-400 group-hover:block hover:bg-zinc-700 hover:text-zinc-100"
                >
                  <X id={domId("search-file-dismiss-icon", path)} size={12} />
                </button>
                <span id={domId("search-file-count", path)} className="shrink-0 rounded-full bg-zinc-800 px-1.5 text-[10px] text-zinc-400 tabular-nums">
                  {list.length}
                </span>
              </div>
              {!isCollapsed
                ? list.map((hit, index) => {
                    const id = domId("search-hit", `${path}:${hit.line}:${hit.column}:${index}`);
                    return (
                      <button
                        id={id}
                        key={`${hit.line}:${hit.column}:${index}`}
                        type="button"
                        role="treeitem"
                        onClick={() => {
                          const first = hit.ranges[0];
                          useEditor.getState().openFile(path, {
                            preview: true,
                            line: hit.line,
                            column: hit.column,
                            endColumn: first ? hit.column + (first[1] - first[0]) : undefined,
                          });
                        }}
                        onDoubleClick={() => useEditor.getState().openFile(path, { line: hit.line, column: hit.column })}
                        className="flex h-[22px] w-full items-center gap-2 pr-2 pl-9 text-left text-xs hover:bg-zinc-800/60"
                        title={`${path}:${hit.line}`}
                      >
                        <span id={`${id}-text`} className="min-w-0 flex-1 truncate font-mono text-[11.5px] whitespace-pre text-zinc-400">
                          <Highlighted id={id} hit={hit} replacement={showReplace && replacement !== "" ? replacement : null} />
                        </span>
                        <span id={`${id}-line`} className="shrink-0 text-[10px] text-zinc-600 tabular-nums">
                          {hit.line}
                        </span>
                      </button>
                    );
                  })
                : null}
            </div>
          );
        })}
      </div>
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
