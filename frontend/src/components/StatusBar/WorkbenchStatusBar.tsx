import { useSuggestionsDisabled } from "@/lib/use-suggestions-disabled";
import { applyFoldLevel, foldCommands, visibleLevels } from "../../lib/fold-level";
import { focusedCodeEditor } from "../Editor/CodeEditor";
import { onSecond } from "../../lib/runtime/shared-clock";
import { listen } from "@tauri-apps/api/event";
import { Braces, Check, CheckCircle2, Coffee, Database, GitBranch, GripVertical, Loader2, Minus, Plus, Sparkles, Timer, TriangleAlert, Unplug, WifiOff } from "lucide-react";
import { useStatusBarDrag } from "./useStatusBarDrag";
import { useLayout } from "../../lib/stores/layout";
import { agentServiceStatus } from "../../lib/agent-client";
import type { AgentServiceStatus } from "../../../../types/agents";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { IndexStatus } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { appVersion } from "../../lib/git-client";
import { projectKey } from "../../lib/paths";
import { indexingLabel, useProjectIndex } from "../../lib/stores/project-index";
import { useActiveProject, useProjects } from "../../lib/stores/projects";
import { activeTabOf, useEditor } from "../../lib/stores/editor";
import { lspKey, useLsp } from "../../lib/stores/lsp";
import { useConnect } from "../../lib/stores/connect";
import { useSettings } from "../../lib/stores/settings";
import { useFontZoom } from "../../lib/zoom";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import type { AppUpdates } from "../../lib/use-git-ui";
import { checkOnline, useOnlineState } from "../../lib/use-online";
import { indexStatus } from "../../lib/workbench-client";
import { codeGraphStatus, rebuildCodeGraph, setCodeGraph } from "../../lib/git-client";
import { GraphUsage } from "../Panels/CodeGraphPanel/GraphUsage";
import { useQuery as useGraphQuery } from "../Panels/CodeGraphPanel/useCodeGraph";
import type { CodeGraphStatus } from "../../../../types/git";
import { TaskStatusItems } from "./TaskStatusItems";
import { AIUsageStatusItem } from "./AIUsageStatusItem";
import { CompletionModelSelector } from "../Settings/CompletionModelSelector";
import { NumberInput } from "../NumberInput";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { toastError } from "../../lib/stores/toasts";

const completionNumberClass = "h-7 w-full rounded border border-zinc-700 bg-zinc-950 px-2 text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";

type Props = {
  workspace: Workspace;
  ui: GitUi;
  updates: AppUpdates;
  hasProject: boolean;
  agentName?: string;
  allProjects: boolean;
  onFocusAgent: () => void;
};

const ENCODING_LABELS: Record<string, string> = {
  "utf-8": "UTF-8",
  "utf-8-bom": "UTF-8 with BOM",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  "windows-1252": "Windows 1252",
};

function Group({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div id={id} className="flex h-full items-stretch empty:hidden">
      {children}
    </div>
  );
}

function Item({ id, title, onClick, children, className }: { id: string; title?: string; onClick?: () => void; children: ReactNode; className?: string }) {
  const base = cn("flex h-full shrink-0 items-center gap-1 px-1.5 whitespace-nowrap", className);
  if (!onClick) {
    return (
      <span id={id} title={title} className={base}>
        {children}
      </span>
    );
  }
  return (
    <button id={id} type="button" title={title} onClick={onClick} className={cn(base, "hover:bg-zinc-800 hover:text-zinc-100")}>
      {children}
    </button>
  );
}

function InlineCompletionItem({ onOpenEditorSettings }: { onOpenEditorSettings: () => void }) {
  const project = useActiveProject();
  const root = projectKey(project?.path ?? "");
  const editor = useSettings(state => state.editor);
  const loaded = useSettings(state => !!state.settings);
  const disabled = useSuggestionsDisabled(project?.path);
  const enabled = editor.completionEnabled && !disabled;
  const panel = useRef<HTMLDivElement>(null);
  const [openRoot, setOpenRoot] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [failedRoot, setFailedRoot] = useState<string | null>(null);
  const title = disabled ? "Disabled by * in .ce-ade/ignore/.suggestionignore" : root ? `Inline AI completion for ${project?.name} is ${enabled ? "on" : "off"}` : "Select a project to manage inline AI completion";

  async function saveCompletion(patch: Partial<Pick<typeof editor, "completionModel" | "completionEnabled" | "completionDelay" | "completionTokens">>) {
    if (!root || saving || !loaded) return;
    const { editor, saveEditor } = useSettings.getState();
    setSaving(true);
    setFailedRoot(null);
    try {
      await saveEditor({ ...editor, ...patch });
    } catch {
      setFailedRoot(root);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button id="status-completion" type="button" popoverTarget="status-completion-popover"
        title={title} aria-label={title} aria-haspopup="dialog" disabled={!root || !loaded}
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (!panel.current) return;
          panel.current.style.right = `clamp(8px, ${window.innerWidth - rect.right}px, 100vw - 20rem - 8px)`;
          panel.current.style.bottom = `${window.innerHeight - rect.top + 4}px`;
        }}
        className={cn("flex shrink-0 items-center gap-1 px-1.5 whitespace-nowrap hover:bg-zinc-800 disabled:opacity-50",
          enabled && "text-sky-300")}>
        <Sparkles id="status-completion-icon" className="size-[1.1em]" aria-hidden="true" />
        <span id="status-completion-state">AI {enabled ? "On" : "Off"}</span>
      </button>
      <div id="status-completion-popover" key={root} ref={panel} popover="auto" role="dialog"
        onToggle={event => setOpenRoot(event.currentTarget.matches(":popover-open") ? root : null)}
        aria-labelledby="status-completion-title"
        className="fixed inset-auto m-0 w-80 max-w-[calc(100vw-1rem)] overflow-visible rounded-lg border border-zinc-700 bg-zinc-900 p-3 text-xs leading-5 text-zinc-200 shadow-xl">
        <div id="status-completion-row" className="flex items-center justify-between gap-3">
          <span id="status-completion-title" className="font-medium">Inline AI completion</span>
          <button id="status-completion-toggle" type="button" role="switch" aria-checked={editor.completionEnabled}
            aria-labelledby="status-completion-title status-completion-project" disabled={saving || !loaded || !root}
            onClick={() => saveCompletion({ completionEnabled: !editor.completionEnabled })}
            className={cn("flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 disabled:opacity-60",
              editor.completionEnabled ? "bg-sky-600" : "bg-zinc-600")}>
            <span id="status-completion-thumb" className={cn("size-4 rounded-full bg-white transition-transform", editor.completionEnabled && "translate-x-4")} />
          </button>
        </div>
        <p id="status-completion-project" className="text-zinc-400">All projects{disabled && ". This project is disabled by * in .ce-ade/ignore/.suggestionignore."}</p>
        <label id="status-completion-model-label" htmlFor="status-completion-model" className="mt-2 mb-1 block text-zinc-400">
          Completion model
        </label>
        {openRoot === root && <CompletionModelSelector id="status-completion-model" dense
          value={editor.completionModel} disabled={saving || !loaded}
          onChange={completionModel => saveCompletion({ completionModel })} />}
        {openRoot === root && <div id="status-completion-limits" className="mt-2 grid grid-cols-2 gap-2">
          <div id="status-completion-delay-field">
            <label id="status-completion-delay-label" htmlFor="status-completion-delay" className="mb-1 block text-zinc-400">Max. typing delay (ms)</label>
            <NumberInput id="status-completion-delay" className={completionNumberClass} min={100} max={3000} step={50}
              commitOnBlur value={editor.completionDelay} disabled={saving || !loaded}
              onChange={completionDelay => saveCompletion({ completionDelay: Math.round(completionDelay) })} />
          </div>
          <div id="status-completion-tokens-field">
            <label id="status-completion-tokens-label" htmlFor="status-completion-tokens" className="mb-1 block text-zinc-400">Max. output tokens</label>
            <NumberInput id="status-completion-tokens" className={completionNumberClass} min={16} max={1024} step={1}
              commitOnBlur value={editor.completionTokens} disabled={saving || !loaded}
              onChange={completionTokens => saveCompletion({ completionTokens: Math.round(completionTokens) })} />
          </div>
        </div>}
        {!enabled && <p id="status-completion-hint" className="mt-1 text-zinc-400">Sends the filename and up to 32,000 characters of file text to Vercel AI Gateway. Charges may apply.</p>}
        {failedRoot === root && <p id="status-completion-error" role="alert" className="text-red-400">Couldn’t save the setting. Try again.</p>}
        <button id="status-completion-settings" type="button" className="mt-2 text-sky-400 hover:underline"
          onClick={() => {
            panel.current?.hidePopover();
            onOpenEditorSettings();
          }}>Editor settings</button>
      </div>
    </>
  );
}

function CursorPosition() {
  const cursor = useEditor((state) => state.cursor);
  if (!cursor) return null;
  return (
    <Item id="status-cursor" title="Go to line (Ctrl+G)">
      Ln {cursor.line}, Col {cursor.column}
      {cursor.selected > 0 ? ` (${cursor.selected} selected)` : ""}
    </Item>
  );
}

function formatDuration(milliseconds: number) {
  if (milliseconds < 1000) return `${milliseconds} ms`;
  if (milliseconds < 60_000) return `${(milliseconds / 1000).toFixed(1)} s`;
  const minutes = Math.floor(milliseconds / 60_000);
  return `${minutes} min ${Math.floor((milliseconds % 60_000) / 1000)} s`;
}

function projectIndexSummary(localPath: boolean, status: IndexStatus | null | undefined) {
  if (!localPath) return "Unavailable on this computer";
  if (status === undefined) return "Checking…";
  if (status === null) return "Status unavailable";
  if (status.ready) return `Indexed · ${status.count.toLocaleString()} files`;
  if (status.startedAtMs) return `Indexing · ${status.count.toLocaleString()} files found`;
  return "Not indexed";
}

function GraphDetails({ project }: { project: string }) {
  const history = useGraphQuery(project, {op: "activity"}, "");
  const [status, setStatus] = useState<CodeGraphStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    let latest = 0;
    const read = async () => {
      const id = ++latest;
      try {
        const result = await codeGraphStatus(project);
        if (active && id === latest) {
          setStatus(result);
          setError("");
        }
      } catch {
        if (active && id === latest) setError("Unable to read graph status.");
      }
    };
    const subscription = listen<CodeGraphStatus>("code-graph-status", () => { if (active) void read(); });
    void subscription.then(read, read);
    return () => { active = false; void subscription.then(stop => stop(), () => {}); };
  }, [project, revision]);
  const enabled = status?.state !== "disabled";
  async function update(toggle: boolean) {
    setBusy(true);
    try {
      if (toggle) {
        await setCodeGraph(!enabled);
        useSettings.setState(s => ({ agents: { ...s.agents, codeGraph: !enabled } }));
      } else await rebuildCodeGraph(project);
      refresh(n => n + 1);
    } catch {
      setError("Could not update the graph. Try again.");
    } finally { setBusy(false); }
  }
  return (
    <section id="status-code-graph" className="mt-3 border-t border-zinc-700/70 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-zinc-100">Code graph</span>
        <span role="status">{status?.state ?? "Loading…"}</span>
      </div>
      {enabled && status?.generation != null && <>
        <div>{status.files.toLocaleString()} files · {status.symbols.toLocaleString()} symbols · {status.edges.toLocaleString()} links</div>
        {status.updated && <div>Last updated {new Date(status.updated).toLocaleString()}</div>}
      </>}
      <div id="status-graph-usage" className="mt-2">
        <div className="font-medium text-zinc-100">Recent agent activity</div>
        {!history ? "Loading agent activity…" : history.activity
          ? <GraphUsage activity={history.activity} />
          : "Activity unavailable. Retrying…"}
      </div>
      {(error || status?.error) && <div role="alert" className="text-amber-400">{error || status?.error}</div>}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={enabled} disabled={busy || !status} onChange={() => void update(true)} />
          Enable for all projects
        </label>
        <button type="button" disabled={busy || !enabled || status?.state === "indexing"}
          className="rounded px-2 hover:bg-zinc-800 focus-visible:outline disabled:opacity-50"
          onClick={() => status ? void update(false) : refresh(n => n + 1)}>
          {status ? "Rebuild" : "Retry"}
        </button>
      </div>
    </section>
  );
}

function IndexStatusItem({ index }: { index: IndexStatus | null }) {
  const currentProject = useActiveProject();
  const projects = useProjects((state) => state.projects);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [now, setNow] = useState(Date.now());
  const [otherStatuses, setOtherStatuses] = useState<Record<string, IndexStatus | null>>({});
  const ready = Boolean(index?.ready);
  const otherProjects = projects.filter((project) => project.id !== currentProject?.id);

  useEffect(() => {
    if (!anchor) return;
    let active = true;
    const update = (status: IndexStatus) => {
      if (!active) return;
      setOtherStatuses((previous) => ({ ...previous, [status.project]: status }));
    };
    const stops = [
      listen<IndexStatus>("index-progress", (event) => update(event.payload)),
      listen<IndexStatus>("index-ready", (event) => update(event.payload)),
    ];
    for (const project of projects) {
      if (project.id === currentProject?.id || !project.localPath) continue;
      void indexStatus(project.path).then(update).catch(() => {
        if (active) setOtherStatuses((previous) => ({ ...previous, [projectKey(project.path)]: null }));
      });
    }
    return () => {
      active = false;
      for (const stop of stops) void stop.then((unlisten) => unlisten());
    };
  }, [anchor, projects, currentProject?.id]);

  useEffect(() => {
    if (!anchor) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !buttonRef.current?.contains(target) && !panelRef.current?.contains(target)) setAnchor(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAnchor(null);
        buttonRef.current?.focus();
      }
    };
    const onResize = () => setAnchor(null);
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [anchor]);

  useEffect(() => {
    if (!anchor || ready) return;
    return onSecond(() => setNow(Date.now()));
  }, [anchor, ready]);

  const projectName = currentProject?.name ?? index?.project.split("/").filter(Boolean).pop() ?? "Project";
  const elapsed = index?.startedAtMs ? Math.max(0, now - index.startedAtMs) : null;

  return (
    <>
      <button
        id="status-index"
        ref={buttonRef}
        type="button"
        title="Project file index and Code Graph agent activity"
        aria-label={ready ? "Indexed project details" : "Project indexing details"}
        aria-expanded={Boolean(anchor)}
        aria-controls="status-index-popover"
        onClick={() => {
          setNow(Date.now());
          setAnchor(anchor ? null : buttonRef.current?.getBoundingClientRect() ?? null);
        }}
        className={cn("flex h-full shrink-0 items-center gap-1 px-1.5 whitespace-nowrap hover:bg-zinc-800 hover:text-zinc-100", index?.truncated && "text-amber-300")}
      >
        {ready ? <Database id="status-index-icon" className="size-[1em]" /> : <Loader2 id="status-index-spinner" className="size-[1em] animate-spin" />}
        <span id="status-index-label" className="w-[4em] truncate text-left">{ready ? "Indexed" : indexingLabel(index)}</span>
      </button>
      {anchor ? createPortal(
        <div
          id="status-index-popover"
          ref={panelRef}
          role="dialog"
          aria-label="Project file index"
          data-covers-browser=""
          className="fixed z-50 max-h-[75vh] w-96 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-md border border-zinc-700 bg-zinc-900 p-3 text-xs leading-5 text-zinc-300 shadow-2xl"
          style={{ left: Math.max(8, Math.min(anchor.left, window.innerWidth - Math.min(384, window.innerWidth - 16) - 8)), bottom: window.innerHeight - anchor.top + 8 }}
        >
          <div className="flex items-center gap-2 font-medium text-zinc-100">
            {ready ? <CheckCircle2 className="size-4 text-emerald-400" /> : <Loader2 className="size-4 animate-spin text-sky-400" />}
            <span id="status-index-state">{ready ? "Index complete" : "Indexing files"}</span>
          </div>
          <div id="status-index-project" className="mt-1 truncate text-zinc-400" title={index?.project}>{projectName}</div>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-zinc-700/70 pt-2">
            <dt className="text-zinc-500">Files {ready ? "indexed" : "found"}</dt>
            <dd id="status-index-count" className="text-right tabular-nums">{(index?.count ?? 0).toLocaleString()}</dd>
            <dt className="text-zinc-500">Started</dt>
            <dd id="status-index-started" className="text-right">{index?.startedAtMs ? new Date(index.startedAtMs).toLocaleString() : "—"}</dd>
            <dt className="text-zinc-500">{ready ? "Time to index" : "Elapsed"}</dt>
            <dd id="status-index-duration" className="text-right tabular-nums">{ready && index?.durationMs != null ? formatDuration(index.durationMs) : elapsed != null ? formatDuration(elapsed) : "—"}</dd>
            <dt className="text-zinc-500">Last indexed</dt>
            <dd id="status-index-last" className="text-right">{index?.lastIndexedAtMs ? new Date(index.lastIndexedAtMs).toLocaleString() : "Never"}</dd>
          </dl>
          {index?.project && <GraphDetails key={index.project} project={index.project} />}
          <button type="button" className="mt-2 hover:underline" onClick={() => {setAnchor(null); useLayout.getState().showTool("codeGraph");}}>Open Code Graph</button>
          {!ready && index?.currentFile ? (
            <div className="mt-2 border-t border-zinc-700/70 pt-2">
              <div className="text-zinc-500">Recently scanned</div>
              <div id="status-index-current-file" className="truncate" title={index.currentFile}>{index.currentFile}</div>
            </div>
          ) : null}
          {index?.truncated ? <p id="status-index-limit" className="mt-2 text-amber-300">File limit reached; some files are not indexed.</p> : null}
          {otherProjects.length > 0 ? (
            <div id="status-index-other-projects" className="mt-3 border-t border-zinc-700/70 pt-2">
              <div className="mb-1 font-medium text-zinc-400">Other projects ({otherProjects.length})</div>
              <ul className="space-y-1">
                {otherProjects.map((project) => {
                  const status = otherStatuses[projectKey(project.path)];
                  return (
                    <li id={`status-index-other-${project.id}`} key={project.id} className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-zinc-200" title={project.name}>{project.name}</span>
                      <span className={cn("shrink-0 text-[10px]", status?.ready ? "text-emerald-400" : "text-zinc-500")}>{projectIndexSummary(project.localPath, status)}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>,
        document.body,
      ) : null}
    </>
  );
}

const sharedItems = [
  ["aiUsage", "AI usage"],
  ["keepAwake", "Keep awake"],
  ["completion", "Inline AI completion"],
  ["zoom", "Font zoom"],
  ["version", "Version and updates"],
] as const;

const workbenchItems = [
  ["offline", "Offline indicator"],
  ["branch", "Git branch", "git"],
  ["gitMissing", "Git missing warning", "git"],
  ["index", "Project index"],
  ["tasks", "Project tasks"],
  ["fold", "Fold levels", "editor"],
  ["cursor", "Cursor position", "editor"],
  ["indent", "Indentation", "editor"],
  ["encoding", "File encoding", "editor"],
  ["eol", "Line endings", "editor"],
  ["lsp", "Language server", "editor"],
  ["language", "Language", "editor"],
  ["relay", "Relay status"],
  ...sharedItems,
] as const;

type StatusKey = typeof workbenchItems[number][0];
type StatusContent = Partial<Record<StatusKey, ReactNode>>;

function StatusBar({ id, content }: { id: string; content: StatusContent }) {
  const hidden = useSettings(state => state.settings?.hiddenStatusBarItems);
  const saved = useSettings(state => state.settings?.statusBarItemOrder);
  const loaded = useSettings(state => !!state.settings);
  const bar = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; trigger: HTMLElement } | null>(null);

  // Unknown IDs have no match. Missing items keep their default relative order.
  const rank = (key: string) => {
    const index = saved?.indexOf(key) ?? -1;
    return index < 0 ? (saved?.length ?? 0) : index;
  };
  const order = [...workbenchItems].sort(([a], [b]) => rank(a) - rank(b));
  const items = order.filter(([key]) => key in content);
  const split = items.findIndex(([key]) => key === "tasks");

  function move(source: string, target: { key: string; after: boolean }) {
    const keys = items.map(([key]) => key);
    const from = keys.findIndex(key => key === source);
    if (!loaded || from < 0 || source === target.key) return;
    const [moved] = keys.splice(from, 1);
    const to = keys.findIndex(key => key === target.key);
    if (to < 0) return;
    const index = to + Number(target.after);
    if (index === from) return;
    keys.splice(index, 0, moved);
    // Chat mode only rearranges the shared slots in the full workbench order.
    let slot = 0;
    const next = order.map(([key]) => key in content ? keys[slot++] : key);
    void useSettings.getState().saveStatusBarItemOrder(next).catch(() =>
      toastError("Couldn’t save status bar order. Try again."));
    if (menu) requestAnimationFrame(() => {
      const row = document.getElementById(`${id}-toggle-${source}`);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest" });
    });
  }

  const drag = useStatusBarDrag(loaded, move);

  function renderItems(entries: typeof items) {
    // The group gap only separates groups, even when their items move independently.
    let previousGroup: string | undefined;
    return entries.map(([key, , group]) => {
      const node = hidden?.includes(key) ? null : content[key];
      if (!node) return null;
      const adjacent = group && group === previousGroup;
      previousGroup = group;
      return (
        <div id={`${id}-item-${key}`} key={key} {...drag(key, false,
          cn("flex shrink-0 items-stretch empty:hidden", adjacent && "-ml-[var(--status-bar-group-gap)]"))}>
          {node}
        </div>
      );
    });
  }

  return (
    <>
      <footer
        id={id}
        ref={bar}
        tabIndex={0}
        aria-label="Status bar"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onContextMenu={event => {
          const target = event.target;
          if (!(target instanceof Element) || !event.currentTarget.contains(target) || target.closest("[popover]")) return;
          event.preventDefault();
          event.stopPropagation();
          const trigger = target.closest("button") ?? event.currentTarget;
          setMenu({ x: event.clientX || trigger.getBoundingClientRect().left, y: event.currentTarget.getBoundingClientRect().top, trigger });
        }}
        style={{ fontSize: "var(--status-bar-text-size)", minHeight: "max(1.5rem, calc(var(--status-bar-text-size) + 0.5rem))" }}
        className={cn("flex min-h-6 shrink-0 items-stretch border-t border-zinc-800 bg-zinc-950 leading-none text-zinc-400 select-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500",
          split < 0 && "justify-end-safe gap-[var(--status-bar-group-gap)] overflow-x-auto [scrollbar-width:none]")}
      >
        {split < 0 ? renderItems(items) : (
          <>
            <div id="status-left" className="flex min-w-0 items-stretch gap-[var(--status-bar-group-gap)] overflow-x-auto [scrollbar-width:none]">
              {renderItems(items.slice(0, split))}
            </div>
            <div id={`${id}-item-tasks`} {...drag("tasks", false, "flex min-w-[4em] flex-1 items-stretch empty:min-w-0 has-[#status-tasks-popover-trigger]:min-w-max")}>
              {!hidden?.includes("tasks") && content.tasks}
            </div>
            <div id="status-right" className="flex min-w-0 items-stretch gap-[var(--status-bar-group-gap)] overflow-x-auto [scrollbar-width:none]">
              {renderItems(items.slice(split + 1))}
            </div>
          </>
        )}
      </footer>
      {menu && (
        <ContextMenu id={`${id}-menu`} label="Status bar items" x={menu.x} y={menu.y} above
          className="max-h-[calc(100vh-3rem)] max-w-[calc(100vw-1rem)] overflow-y-auto"
          onClose={() => {
            setMenu(null);
            (menu.trigger.isConnected && !menu.trigger.matches(":disabled") ? menu.trigger : bar.current)?.focus({ preventScroll: true });
          }}>
          {items.map(([key, label], index) => {
            const checked = !hidden?.includes(key);
            const itemId = `${id}-toggle-${key}`;
            return (
              <div id={`${itemId}-row`} key={key} {...drag(key, true)}
                onKeyDown={event => {
                  if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
                  event.preventDefault();
                  event.stopPropagation();
                  const down = event.key === "ArrowDown";
                  const neighbor = items[index + (down ? 1 : -1)];
                  if (neighbor) move(key, { key: neighbor[0], after: down });
                }}>
                <ContextMenuItem id={itemId} label={label} checked={checked} disabled={!loaded}
                  title="Toggle visibility. Drag or use Alt + Up/Down to move."
                  icon={<Check id={`${itemId}-check`} aria-hidden="true" className={cn(!checked && "invisible")} />}
                  trailing={<GripVertical id={`${itemId}-grip`} aria-hidden="true" className="shrink-0 cursor-grab touch-none text-zinc-500" />}
                  onClick={() => void useSettings.getState().toggleStatusBarItem(key).catch(() =>
                    toastError("Couldn’t save status bar items. Try again."))} />
              </div>
            );
          })}
        </ContextMenu>
      )}
    </>
  );
}

const relayIndicators = {
  off: { label: "Remote access off", Icon: Unplug, color: "" },
  connecting: { label: "Remote access connecting…", Icon: Loader2, color: "motion-safe:animate-spin" },
  offline: { label: "Remote access reconnecting…", Icon: Loader2, color: "motion-safe:animate-spin text-amber-400" },
  online: { label: "Remote access on", Icon: CheckCircle2, color: "text-emerald-400" },
  unregistered: { label: "Relay approval required for this computer", Icon: TriangleAlert, color: "text-amber-400" },
  failed: { label: "Remote access failed", Icon: TriangleAlert, color: "text-amber-400" },
};

function RelayStatusItem() {
  const status = useConnect(state => state.view?.hosting ? state.view.status : undefined);
  const error = useConnect(state => state.view?.error);
  if (!status) return null;
  const { label, Icon, color } = relayIndicators[status];
  return (
    <Item id="status-relay" title={`${error || label} — Open Connect`}
      onClick={() => useLayout.getState().showTool("connect")}
      className="focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-500">
      <Icon id="status-relay-icon" aria-hidden="true" className={cn("size-[1.1em]", color)} />
      <span id="status-relay-label" className="sr-only lg:not-sr-only">{label}</span>
      {error && <span id="status-relay-reason" className="sr-only">. {error.replace(/[.!]$/, "")}</span>}
      <span id="status-relay-action" className="sr-only">. Open Connect</span>
    </Item>
  );
}

function KeepAwakeItem() {
  const settings = useSettings(state => state.settings?.keepAwake);
  const save = useSettings(state => state.saveKeepAwake);
  const error = useSettings(state => state.keepAwakeError);
  const enabled = !!settings?.enabled;
  const [status, setStatus] = useState<AgentServiceStatus["keepAwake"]>();

  useEffect(() => {
    if (!enabled) {
      setStatus(undefined);
      return;
    }
    let disposed = false;
    let timer: number;
    async function refresh() {
      const service = await agentServiceStatus().catch(() => null);
      if (disposed) return;
      setStatus(!service ? "unavailable" : service.running ? service.keepAwake ?? "unavailable" : "idle");
      timer = window.setTimeout(refresh, 5000);
    }
    void refresh();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [enabled]);

  const warning = error || (enabled && status === "unavailable");
  const Icon = warning ? TriangleAlert : status === "delay" ? Timer : Coffee;
  const detail = error || (!enabled ? "Off" : status === "active" ? "Keeping the computer awake"
    : status === "delay" ? "Waiting before allowing sleep"
    : warning ? "Unavailable. Check the agent service in Settings."
    : status === "idle" ? "On, allowing normal sleep" : "On");
  const title = `Keep awake · ${detail}\nClick to turn ${enabled ? "off" : "on"}. Change timers in App settings.`;
  return (
    <button id="status-keep-awake" type="button" disabled={!settings} aria-pressed={enabled}
      aria-label={`Keep awake while agents work. ${detail}`} title={title}
      onClick={() => void save({ enabled: !enabled })}
      className={cn("flex h-full shrink-0 items-center gap-1 px-1.5 hover:bg-zinc-800 focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-sky-500",
        enabled && "text-sky-400", warning && "text-amber-400")}>
      <Icon id="status-keep-awake-icon" className="size-3.5" aria-hidden="true" />
      {enabled && <span id="status-keep-awake-label" className="whitespace-nowrap">{warning ? "Check sleep" : status === "delay" ? "Sleep delay" : status === "active" ? "Awake" : "Keep awake"}</span>}
    </button>
  );
}

type StatusControlsProps = { updates: AppUpdates; onOpenEditorSettings: () => void };

function useStatusControls({ updates, onOpenEditorSettings }: StatusControlsProps) {
  const zoom = useFontZoom();
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    appVersion()
      .then(setVersion)
      .catch(() => setVersion(null));
  }, []);

  return {
    aiUsage: <AIUsageStatusItem />,
    keepAwake: <KeepAwakeItem />,
    completion: <InlineCompletionItem onOpenEditorSettings={onOpenEditorSettings} />,
    zoom: (
      <Group id="status-group-zoom">
        <span id="status-zoom" className="flex h-full items-center px-1">
          <button
            id="status-zoom-out"
            type="button"
            title="Smaller font (Ctrl+-)"
            aria-label="Smaller font"
            disabled={zoom.atMin}
            onClick={zoom.decrease}
            className="flex size-5 items-center justify-center rounded hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
          >
            <Minus id="status-zoom-out-icon" className="size-[1em]" />
          </button>
          <button
            id="status-zoom-reset"
            type="button"
            title="Reset font size (Ctrl+0)"
            onClick={zoom.reset}
            className="h-5 min-w-10 rounded px-1 tabular-nums hover:bg-zinc-800 hover:text-zinc-100"
          >
            {zoom.zoom}%
          </button>
          <button
            id="status-zoom-in"
            type="button"
            title="Larger font (Ctrl++)"
            aria-label="Larger font"
            disabled={zoom.atMax}
            onClick={zoom.increase}
            className="flex size-5 items-center justify-center rounded hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
          >
            <Plus id="status-zoom-in-icon" className="size-[1em]" />
          </button>
        </span>
      </Group>
    ),
    version: updates.availableVersion ? (
      <Group id="status-group-version">
        <Item id="status-update" onClick={updates.showPending} className="text-sky-300" title={`Update to v${updates.availableVersion}`}>
          Update to v{updates.availableVersion}
        </Item>
      </Group>
    ) : version ? (
      <Group id="status-group-version">
        <Item id="status-version" className="text-zinc-600" title={`ce-ade ${version}`}>
          v{version}
        </Item>
      </Group>
    ) : null,
  };
}

export function ChatModeStatusBar(props: StatusControlsProps) {
  const content = useStatusControls(props);
  return <StatusBar id="chat-mode-status-bar" content={content} />;
}

export function WorkbenchStatusBar({ workspace, ui, updates, hasProject, allProjects, agentName }: Props) {
  const index = useProjectIndex((state) => state.status);
  const { online, checking } = useOnlineState();
  const tab = useEditor((state) => activeTabOf(state));
  const doc = useEditor((state) => {
    const active = activeTabOf(state);
    return active?.kind === "file" ? state.docs[active.path] : undefined;
  });
  const project = useEditor((state) => state.project);
  const editorSettings = useSettings((state) => state.editor);
  const status = workspace.activeStatus;
  const controls = useStatusControls({ updates, onOpenEditorSettings: () => useEditor.getState().openSettings("editor") });

  const showDoc = !agentName && tab?.kind === "file" && doc?.status === "ready";
  const languageServer =
    showDoc && editorSettings.languageServersEnabled
      ? (editorSettings.languageServers.find((server) => server.enabled && server.languages.includes(doc?.language ?? "")) ?? null)
      : null;
  const liveServer = useLsp((state) => (project && languageServer ? state.servers[lspKey(project, languageServer.id)] : undefined));
  const lspProblem = liveServer?.state === "notFound" || liveServer?.state === "crashed" || liveServer?.state === "error";
  const lspTitle = liveServer?.message ? `${languageServer?.label}: ${liveServer.message}` : `${languageServer?.label ?? ""} language server`;

  const content = {
    offline: !online ? (
      <Group id="status-group-offline">
        <Item
          id="status-offline"
          className="text-amber-300"
          title={checking ? "Checking connection…" : "Offline mode — click to check connection"}
          onClick={() => void checkOnline()}
        >
          <WifiOff id="status-offline-icon" className="size-[1.1em]" />
          <span id="status-offline-label">{checking ? "Checking…" : "Offline"}</span>
        </Item>
      </Group>
    ) : null,
    branch: !agentName && !allProjects && status ? (
      <Group id="status-group-git">
        <Item
          id="status-branch"
          title="Switch or create a branch"
          onClick={workspace.activePath ? () => ui.openBranches(workspace.activePath as string) : undefined}
          className="text-zinc-300"
        >
          <GitBranch id="status-branch-icon" className="size-[1.1em]" />
          <span id="status-branch-label" className="flex">
            <span id="status-branch-name" className="max-w-40 truncate">
              {status.detached ? `(${status.branch.slice(0, 7)})` : status.branch}
            </span>
            <span id="status-branch-dirty" className={cn(!status.dirty && "invisible")}>*</span>
          </span>
        </Item>
      </Group>
    ) : null,
    gitMissing: !agentName && !allProjects && !workspace.gitReady ? (
      <Item id="status-git-missing" className="text-amber-300" title="Install Git and make sure git is on PATH">
        <TriangleAlert id="status-git-missing-icon" className="size-[1.1em]" />
        Git missing
      </Item>
    ) : null,
    index: !agentName && hasProject && !allProjects ? (
      <Group id="status-group-index">
        <IndexStatusItem index={index} />
      </Group>
    ) : null,
    tasks: agentName ? (
      <Item id="status-agent-tasks" title={"Show tasks on " + agentName} onClick={() => useLayout.getState().showTool("tasks")}>
        <span id="status-agent-tasks-label" className="max-w-44 truncate">Tasks · {agentName}</span>
      </Item>
    ) : hasProject && !allProjects ? <TaskStatusItems /> : null,
    fold: showDoc && (
      <Group id="status-group-editor">
        <div id="status-fold-levels" className="flex items-stretch tabular-nums">
          {visibleLevels(editorSettings.foldLevels).map(level => (
            <button id={`status-fold-${level}`} key={level} type="button" title={foldCommands[level].label}
              aria-label={foldCommands[level].label} className="min-w-4 px-1 hover:bg-zinc-800 hover:text-zinc-100"
              onMouseDown={event => event.preventDefault()}
              onClick={() => void applyFoldLevel(focusedCodeEditor(), level, editorSettings.foldSubLevels)}>
              {level || "∞"}
            </button>
          ))}
        </div>
      </Group>
    ),
    cursor: showDoc && <CursorPosition />,
    indent: showDoc && <Item id="status-indent">{editorSettings.insertSpaces ? `Spaces: ${editorSettings.tabSize}` : `Tab size: ${editorSettings.tabSize}`}</Item>,
    encoding: showDoc && <Item id="status-encoding">{ENCODING_LABELS[doc.encoding] ?? doc.encoding}</Item>,
    eol: showDoc && <Item id="status-eol">{doc.eol === "crlf" ? "CRLF" : "LF"}</Item>,
    lsp: showDoc && languageServer ? (
      <Item
        id="status-lsp"
        title={lspTitle}
        onClick={() => useEditor.getState().openSettings("editor")}
        className={lspProblem ? "text-amber-300" : undefined}
      >
        {liveServer?.state === "starting" || liveServer?.progress ? (
          <Loader2 id="status-lsp-spinner" className="size-[1em] animate-spin" />
        ) : lspProblem ? (
          <TriangleAlert id="status-lsp-warning" className="size-[1em]" />
        ) : (
          <Braces id="status-lsp-icon" className="size-[1em]" />
        )}
        <span id="status-lsp-label" className="max-w-48 truncate">
          {liveServer?.progress ?? (lspProblem ? `${languageServer.label}: ${liveServer?.state === "notFound" ? "not installed" : "stopped"}` : languageServer.label)}
        </span>
      </Item>
    ) : null,
    language: showDoc && <Item id="status-language" className="capitalize">{doc.language}</Item>,
    relay: <RelayStatusItem />,
    ...controls,
  } satisfies Record<StatusKey, ReactNode>;

  return <StatusBar id="workbench-status-bar" content={content} />;
}
