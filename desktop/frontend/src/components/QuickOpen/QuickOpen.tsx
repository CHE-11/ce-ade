import { ArrowRight, Check, Folder, FolderGit2, Hash, Search, SquareFunction } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { QuickOpenHit } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { COMMAND_GROUPS, fuzzyScore, keybindingLabel, type Command } from "../../lib/commands";
import { documentModel } from "../../lib/monaco/documents";
import { dirName, fileName, joinPath } from "../../lib/paths";
import { activeTabOf, useEditor } from "../../lib/stores/editor";
import { orderedProjects, useProjects, workspaceProjects } from "../../lib/stores/projects";
import { domId } from "../../lib/tree";
import { indexProject, mentionSearch, quickOpen } from "../../lib/workbench-client";
import { requestAgentFocus, resolveAttachedPath } from "../../lib/agent-context";
import { useAgents } from "../../lib/stores/agents";
import { createDeepSearch, type DeepHit } from "../../lib/deep-search";
import { acquireProjectWatch } from "../../lib/project-watch";
import { openSavedProjectFile } from "../../lib/open-project";
import { openFiles, useFiles } from "@/lib/standalone";
import { FileIcon } from "../Editor/FileIcon";

export type QuickOpenPicker = "projects" | "deep-search" | null;

type Props = {
  open: boolean;
  /** Text the box starts with, such as ">" for commands. */
  initial: string;
  nonce: number;
  /** Locks the box to one list. `projects` searches saved projects by name. */
  picker: QuickOpenPicker;
  project: string | null;
  commands: readonly Command[];
  onClose: () => void;
  onSearchInFiles: (text: string) => void;
  onSelectProject: (id: string) => void;
};

type Row = {
  id: string;
  label: ReactNode;
  detail?: ReactNode;
  icon: ReactNode;
  trailing?: ReactNode;
  group?: string;
  folderPath?: string;
  disabledReason?: string;
  run: (side: boolean) => void;
};

type SymbolEntry = { name: string; kind: string; line: number; column: number };

const SYMBOL_PATTERNS: { kind: string; pattern: RegExp }[] = [
  { kind: "class", pattern: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/ },
  { kind: "function", pattern: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/ },
  { kind: "interface", pattern: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/ },
  { kind: "type", pattern: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]/ },
  { kind: "enum", pattern: /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/ },
  { kind: "const", pattern: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/ },
  { kind: "function", pattern: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_][\w]*)/ },
  { kind: "struct", pattern: /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_][\w]*)/ },
  { kind: "enum", pattern: /^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_][\w]*)/ },
  { kind: "trait", pattern: /^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_][\w]*)/ },
  { kind: "impl", pattern: /^\s*impl(?:<[^>]*>)?\s+([A-Za-z_][\w:<>, ]*)/ },
  { kind: "mod", pattern: /^\s*(?:pub\s+)?mod\s+([A-Za-z_][\w]*)/ },
  { kind: "function", pattern: /^\s*(?:async\s+)?def\s+([A-Za-z_][\w]*)/ },
  { kind: "class", pattern: /^\s*class\s+([A-Za-z_][\w]*)\s*[(:]/ },
  { kind: "func", pattern: /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)/ },
  { kind: "heading", pattern: /^(#{1,6}\s+.+)$/ },
  { kind: "method", pattern: /^\s+(?:public\s+|private\s+|protected\s+|static\s+|async\s+|readonly\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/ },
];

const NOT_METHODS = new Set(["if", "for", "while", "switch", "catch", "return", "function", "else"]);

function extractSymbols(text: string): SymbolEntry[] {
  const symbols: SymbolEntry[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length && symbols.length < 2000; index += 1) {
    const line = lines[index];
    for (const { kind, pattern } of SYMBOL_PATTERNS) {
      const match = pattern.exec(line);
      if (!match) continue;
      const name = match[1].trim();
      if (kind === "method" && NOT_METHODS.has(name)) continue;
      symbols.push({ name, kind, line: index + 1, column: Math.max(1, line.indexOf(name) + 1) });
      break;
    }
  }
  return symbols;
}

/** Character indexes where `query` matches `text` in order. Empty when the query does not fit. */
function matchIndices(text: string, query: string) {
  const indices = new Set<number>();
  const haystack = text.toLowerCase();
  let index = 0;
  for (const char of query.toLowerCase().trim()) {
    if (char === " ") continue;
    const found = haystack.indexOf(char, index);
    if (found < 0) return new Set<number>();
    indices.add(found);
    index = found + 1;
  }
  return indices;
}

function HighlightPath({ id, text, indices, offset }: { id: string; text: string; indices: Set<number>; offset: number }) {
  return (
    <>
      {[...text].map((char, index) =>
        indices.has(index + offset) ? (
          <span id={`${id}-${index}`} key={index} className="font-semibold text-sky-300">
            {char}
          </span>
        ) : (
          char
        ),
      )}
    </>
  );
}

export function QuickOpen({ open, initial, nonce, picker, project, commands, onClose, onSearchInFiles, onSelectProject }: Props) {
  const [value, setValue] = useState(initial);
  const [hits, setHits] = useState<QuickOpenHit[]>([]);
  const [includeFolders, setIncludeFolders] = useState(false);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const recent = useEditor((state) => state.recent);
  const activeTab = useEditor((state) => activeTabOf(state));
  const projects = useProjects((state) => state.projects);
  const recentFiles = useFiles(state => state.recent);
  const activeProjectId = useProjects((state) => state.activeId);
  const activeGroup = useProjects((state) => state.groups.find((group) => group.id === state.activeId) ?? null);

  useEffect(() => {
    if (!open) return;
    setValue(initial);
    setSelected(0);
    window.setTimeout(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }, 0);
  }, [open, initial, nonce]);

  const deferredValue = useDeferredValue(value);
  const mode =
    picker ?? (value.startsWith(">") ? "commands" : value.startsWith("@") ? "symbols" : value.startsWith(":") ? "line" : value.startsWith("#") ? "text" : "files");
  const listValue = deferredValue.startsWith(value.slice(0, 1)) || value.length === 0 ? deferredValue : value;
  const deep = mode === "deep-search";
  const fileQuery = deep ? value.trim() : mode === "files" ? listValue.trim() : "";
  const [pathPart, linePart] = useMemo(() => {
    const match = /^(.*?)(?::(\d+)(?::(\d+))?)?$/.exec(fileQuery);
    return [match?.[1] ?? fileQuery, match?.[2] ? Number(match[2]) : null];
  }, [fileQuery]);

  const canAttach = deep && activeTab?.kind === "agent" && !!project;
  const session = useMemo(() => {
    if (!open || !deep) return null;
    return createDeepSearch(projects, acquireProjectWatch, indexProject, canAttach
      ? (root, query, limit, recent) => mentionSearch(root, query, "all", limit, recent)
      : quickOpen);
  }, [open, deep, projects, canAttach]);
  const [result, setResult] = useState<{
    session: typeof session;
    query: string;
    hits: DeepHit[];
    failed: number;
    total: number;
  } | null>(null);
  const current = session && result?.session === session && result.query === pathPart ? result : null;
  useEffect(() => () => session?.close(), [session]);
  useEffect(() => {
    if (!session) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const matches = await session.find(pathPart, controller.signal);
      if (!controller.signal.aborted) setResult({ session, query: pathPart, ...matches });
    }, 40);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [session, pathPart]);

  useEffect(() => {
    if (!open || mode !== "files" || !project) return;
    let cancelled = false;
    const timer = window.setTimeout(
      () => {
        const roots = workspaceProjects(project);
        const search = (root: string, recentPaths: string[]) =>
          includeFolders || /[\\/]/.test(pathPart)
            ? mentionSearch(root, pathPart, includeFolders ? "all" : "files", 60, recentPaths)
            : quickOpen(root, pathPart, 60, recentPaths);
        const request = roots
          ? Promise.all(roots.map((saved) => search(saved.path, [])))
            .then((results) => results.flatMap((items, index) => items.map((hit) => {
              const prefix = roots[index].path;
              return { ...hit, searchPath: hit.path, path: joinPath(prefix, hit.path), indices: hit.indices.map((position) => position + prefix.length + 1) };
            })).sort((left, right) => right.score - left.score || left.path.localeCompare(right.path)).slice(0, 60))
          : search(project, recent.slice(0, 30));
        void request
          .then((result) => {
            if (!cancelled) setHits(result);
          })
          .catch(() => {
            if (!cancelled) setHits([]);
          });
      },
      pathPart ? 40 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, mode, pathPart, project, recent, activeProjectId, projects, activeGroup, includeFolders]);

  const symbols = useMemo(() => {
    if (!open || mode !== "symbols" || !project || activeTab?.kind !== "file") return [];
    const text = documentModel(project, activeTab.path)?.getValue() ?? "";
    return extractSymbols(text);
  }, [open, mode, project, activeTab]);

  const rows = useMemo<Row[]>(() => {
    if (mode === "projects" || mode === "commands") {
      const palette = mode === "commands";
      const query = (palette ? listValue.slice(1) : listValue).trim();
      const projectMatches = [...orderedProjects(projects), ...recentFiles.map(path => ({ path, id: "standalone:" + path, name: fileName(path) }))]
        .filter((item) => !palette || item.id !== activeProjectId)
        .map((item) => ({ item, group: "Project" as const, score: fuzzyScore(`${item.name} ${item.path}`, query) }))
        .filter((entry) => entry.score > 0);
      const commandMatches = (palette ? commands : [])
        .filter((command) => !command.disabled || command.disabledReason)
        .map((command) => ({
          command,
          group: command.group,
          score: fuzzyScore(`${command.group}: ${command.label} ${command.keywords ?? ""}`, query),
        }))
        .filter((entry) => entry.score > 0);
      const matches = [...commandMatches, ...projectMatches].sort(
        (left, right) => right.score - left.score || COMMAND_GROUPS.indexOf(left.group) - COMMAND_GROUPS.indexOf(right.group),
      );
      return (palette ? matches.slice(0, 80) : matches).map((match) => {
        if ("item" in match) {
          const { item } = match;
          const nameIndices = matchIndices(item.name, query);
          const pathIndices = matchIndices(item.path, query);
          return {
            id: palette ? `project:${item.id}` : item.id,
            group: palette ? "Project" : undefined,
            label: <HighlightPath id={domId("quick-open-project-name", item.id)} text={item.name} indices={nameIndices} offset={0} />,
            detail: <HighlightPath id={domId("quick-open-project-path", item.id)} text={item.path} indices={pathIndices} offset={0} />,
            icon: item.id.startsWith("standalone:") ? <FileIcon id={domId("quick-open-file-project", item.id)} path={item.path}/> : <FolderGit2 id={domId("quick-open-project-icon", item.id)} size={13} className="text-sky-400" />,
            trailing:
              item.id === activeProjectId ? (
                <span id={domId("quick-open-project-current", item.id)} className="flex items-center gap-1 text-[10px] text-zinc-500">
                  <Check id={domId("quick-open-project-current-icon", item.id)} size={11} />
                  Current
                </span>
              ) : null,
            run: () => item.id.startsWith("standalone:") ? void openFiles([item.path], "agent") : onSelectProject(item.id),
          };
        }
        const { command } = match;
        return {
          id: command.id,
          label: command.label,
          disabledReason: command.disabled ? command.disabledReason : undefined,
          detail: command.disabled ? command.disabledReason : undefined,
          group: command.group,
          icon: <ArrowRight id={domId("quick-open-command-icon", command.id)} size={13} className="text-zinc-500" />,
          trailing: command.keybinding ? (
            <kbd id={domId("quick-open-command-kbd", command.id)} className="rounded border border-zinc-700 px-1 font-sans text-[10px] text-zinc-500">
              {keybindingLabel(command.keybinding)}
            </kbd>
          ) : null,
          run: () => command.run(),
        };
      });
    }
    if (mode === "symbols") {
      const query = listValue.slice(1).trim();
      const path = activeTab?.kind === "file" ? activeTab.path : null;
      if (!path) return [];
      return symbols
        .map((symbol) => ({ symbol, score: fuzzyScore(symbol.name, query) }))
        .filter((item) => item.score > 0)
        .sort((left, right) => (query ? right.score - left.score : left.symbol.line - right.symbol.line))
        .slice(0, 200)
        .map(({ symbol }) => ({
          id: `${symbol.line}:${symbol.name}`,
          label: symbol.name,
          detail: symbol.kind,
          icon: <SquareFunction id={domId("quick-open-symbol-icon", `${symbol.line}`)} size={13} className="text-violet-300" />,
          trailing: (
            <span id={domId("quick-open-symbol-line", `${symbol.line}`)} className="text-[10px] text-zinc-600 tabular-nums">
              {symbol.line}
            </span>
          ),
          run: () => useEditor.getState().openFile(path, { line: symbol.line, column: symbol.column, endColumn: symbol.column + symbol.name.length }),
        }));
    }
    if (mode === "line") {
      const match = /^:(\d+)(?::(\d+))?/.exec(listValue.trim());
      const path = activeTab?.kind === "file" ? activeTab.path : null;
      if (!path) return [{ id: "line-none", label: "Open a file first", icon: <Hash id="quick-open-line-icon" size={13} />, run: () => undefined }];
      const line = match ? Number(match[1]) : null;
      const column = match?.[2] ? Number(match[2]) : 1;
      const total = project ? (documentModel(project, path)?.getLineCount() ?? 0) : 0;
      return [
        {
          id: "line-go",
          label: line ? `Go to line ${line}${match?.[2] ? `, column ${column}` : ""}` : `Type a line number between 1 and ${total}`,
          icon: <Hash id="quick-open-line-icon" size={13} className="text-zinc-500" />,
          run: () => {
            if (line) useEditor.getState().openFile(path, { line, column });
          },
        },
      ];
    }
    if (mode === "text") {
      const text = listValue.slice(1).trim();
      return [
        {
          id: "text-search",
          label: text ? `Search for "${text}" in files` : "Type text to search in files",
          icon: <Search id="quick-open-text-icon" size={13} className="text-zinc-500" />,
          run: () => {
            if (text) onSearchInFiles(text);
          },
        },
      ];
    }
    const files: (QuickOpenHit & Partial<Pick<DeepHit, "owner" | "folder">> & { searchPath?: string })[] = deep ? current?.hits ?? [] : hits;
    return files.map((hit) => {
      const owner = hit.owner;
      const id = owner ? JSON.stringify([owner.id, hit.path]) : hit.path;
      const name = fileName(hit.path);
      const dir = dirName(hit.path);
      const indices = new Set(hit.indices);
      const nameOffset = hit.path.length - name.length;
      return {
        id,
        folderPath: hit.folder ? (hit.searchPath ?? hit.path) : undefined,
        label: <HighlightPath id={domId("quick-open-name", id)} text={name} indices={indices} offset={nameOffset} />,
        detail: owner || dir ? <>
          {owner && <span id={domId("quick-open-owner", id)} title={owner.path}>{owner.name}{dir && " · "}</span>}
          {dir && <HighlightPath id={domId("quick-open-dir", id)} text={dir} indices={indices} offset={0} />}
        </> : null,
        icon: hit.folder
          ? <Folder id={domId("quick-open-folder-icon", id)} size={13} className="text-sky-400" />
          : <FileIcon id={domId("quick-open-file-icon", id)} path={hit.path} />,
        run: (side: boolean) => {
          if (owner) {
            void openSavedProjectFile(owner.path, hit.path, { line: linePart ?? undefined, column: 1 });
            return;
          }
          const state = useEditor.getState();
          let group: string | undefined;
          if (side) {
            if (state.groups.length < 2) state.splitRight();
            group = useEditor.getState().groups.find((item) => item.id !== state.activeGroup)?.id;
          }
          state.openFile(hit.path, { group, line: linePart ?? undefined, column: 1 });
        },
      };
    });
  }, [recentFiles, mode, deep, current, listValue, commands, symbols, activeTab, hits, linePart, project, projects, activeProjectId, onSearchInFiles, onSelectProject]);

  useEffect(() => {
    setSelected(0);
  }, [value]);

  useEffect(() => {
    document.getElementById(`quick-open-row-${selected}`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  if (!open) return null;

  const addToChat = () => {
    const hit = current?.hits[selected];
    const agents = useAgents.getState();
    const tab = activeTabOf(useEditor.getState());
    if (!hit || !project || agents.project !== project || tab?.kind !== "agent" || tab !== activeTab) return;
    const { contextPath } = resolveAttachedPath(project, !!workspaceProjects(project), hit.owner.path, hit.path);
    agents.addContext({
      path: contextPath, folder: !!hit.folder, startLine: null, endLine: null, text: null, language: "",
    }, undefined, { agent: tab.agent, session: tab.session });
    onClose();
    requestAgentFocus();
  };

  const accept = (index: number, side = false) => {
    const row = rows[index];
    if (!row || row.disabledReason) return;
    if (row.folderPath) {
      setValue(row.folderPath + "/");
      inputRef.current?.focus();
      return;
    }
    onClose();
    window.setTimeout(() => row.run(side), 0);
  };

  const placeholder = canAttach ? "Search files and folders across all projects" : deep ? "Search files across all projects" :
    mode === "projects"
      ? "Select a project by name"
      : mode === "commands"
        ? "Type a command or project name"
        : mode === "symbols"
          ? "Go to symbol in file"
          : mode === "line"
            ? "Go to line"
            : mode === "text"
              ? "Search in files"
              : "Search files by name or path. Type > for commands, @ for symbols, : for a line, # for text";
  const emptyLabel = deep && !current ? "Searching projects…" :
    current && current.failed > 0 && current.failed === current.total ? "Could not search any projects." :
    mode === "projects" ? (projects.length === 0 ? "No projects." : "No matches.") : mode === "files" && !project ? "Open a project first." : mode === "symbols" ? "No symbols found in this file." : "No matches.";

  return (
    <div id="quick-open-backdrop" data-covers-browser="" className="fixed inset-0 z-50 flex justify-center bg-black/30 pt-[12vh]" onMouseDown={onClose}>
      <div
        id="quick-open"
        role="dialog"
        aria-modal="true"
        aria-label={deep ? "Deep Search" : mode === "projects" ? "Select a project by name" : "Quick open"}
        onMouseDown={(event) => event.stopPropagation()}
        className="flex max-h-[60vh] w-full max-w-xl flex-col self-start overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 shadow-2xl"
      >
        <input
          id="quick-open-input"
          ref={inputRef}
          value={value}
          spellCheck={false}
          autoComplete="off"
          placeholder={placeholder}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              if (rows.length) setSelected((current) => Math.min(rows.length - 1, current + 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setSelected((current) => Math.max(0, current - 1));
            } else if (event.key === "PageDown") {
              event.preventDefault();
              if (rows.length) setSelected((current) => Math.min(rows.length - 1, current + 10));
            } else if (event.key === "PageUp") {
              event.preventDefault();
              setSelected((current) => Math.max(0, current - 10));
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (canAttach && event.shiftKey) addToChat();
              else accept(selected, event.ctrlKey || event.metaKey);
            }
          }}
          style={{ height: "calc(var(--search-text-size) + 20px)", fontSize: "var(--search-text-size)" }}
          className="shrink-0 border-b border-zinc-800 bg-transparent px-3 text-zinc-100 outline-none placeholder:text-zinc-600"
        />
        <div id="quick-open-list" ref={listRef} role="listbox" className="min-h-0 flex-1 overflow-auto py-1">
          {rows.length === 0 ? (
            <p id="quick-open-empty" className="px-3 py-3 text-xs text-zinc-500">
              {emptyLabel}
            </p>
          ) : (
            rows.map((row, index) => (
              <div
                id={`quick-open-row-${index}`}
                key={row.id}
                role="option"
                aria-selected={index === selected}
                aria-disabled={row.disabledReason ? true : undefined}
                title={row.disabledReason}
                onMouseMove={() => setSelected(index)}
                onClick={(event) => accept(index, event.ctrlKey || event.metaKey)}
                style={{ height: "var(--search-row-height)", fontSize: "var(--search-text-size)" }}
                className={cn("flex items-center gap-2 px-3", row.disabledReason ? "cursor-not-allowed opacity-75" : "cursor-pointer", index === selected ? "bg-sky-500/20 text-zinc-100" : "text-zinc-300")}
              >
                <span id={`quick-open-row-icon-${index}`} className="flex w-4 shrink-0 justify-center">
                  {row.icon}
                </span>
                {row.group ? (
                  <span id={`quick-open-row-group-${index}`} className="shrink-0 text-zinc-500">
                    {row.group}:
                  </span>
                ) : null}
                <span id={`quick-open-row-label-${index}`} className="shrink-0 truncate">
                  {row.label}
                </span>
                {row.detail ? (
                  <span id={`quick-open-row-detail-${index}`} className="min-w-0 flex-1 truncate text-zinc-500">
                    {row.detail}
                  </span>
                ) : (
                  <span id={`quick-open-row-fill-${index}`} className="flex-1" />
                )}
                {row.trailing ? (
                  <span id={`quick-open-row-trailing-${index}`} className="shrink-0">
                    {row.trailing}
                  </span>
                ) : null}
              </div>
            ))
          )}
        </div>
        {deep || mode === "files" || mode === "projects" ? (
          <div id="quick-open-footer" className="flex shrink-0 gap-3 border-t border-zinc-800 px-3 py-1 text-[10px] text-zinc-600">
            <span id="quick-open-hint-open">{rows[selected]?.folderPath ? "Enter to search inside" : "Enter to open"}</span>
            {canAttach && (
              <button
                id="deep-search-add-to-chat"
                type="button"
                aria-keyshortcuts="Shift+Enter"
                disabled={!current?.hits[selected]}
                onClick={addToChat}
                className="text-sky-400 hover:underline disabled:opacity-50"
              >
                Shift+Enter to add to chat
              </button>
            )}
            {deep && <span id="deep-search-hint-line">name:42 jumps to a line</span>}
            {current && current.failed > 0 && current.failed < current.total && (
              <span id="deep-search-failures" className="text-amber-400">{current.failed} of {current.total} projects unavailable</span>
            )}
            {mode === "files" ? (
              <>
                <button id="quick-open-toggle-folders" type="button" aria-pressed={includeFolders} onClick={() => { setIncludeFolders((enabled) => !enabled); setSelected(0); inputRef.current?.focus(); }} className={cn("hover:text-zinc-300", includeFolders && "text-sky-400")}>
                  {includeFolders ? "Folders on" : "Folders off"}
                </button>
                <span id="quick-open-hint-side">Ctrl+Enter to open to the side</span>
                <span id="quick-open-hint-line">name:42 jumps to a line</span>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
