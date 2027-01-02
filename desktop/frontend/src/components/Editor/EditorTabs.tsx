import { Archive, UnfoldHorizontal, ArrowLeftToLine, ArrowRightToLine, Check, FileCheck, FileX, MessageSquare, MessageSquareX, CircleAlert, CircleCheck, CircleDashed, CircleHelp, CircleSlash, CircleX, Columns2, Copy, FolderSearch, GitCompare, GitGraph, GitPullRequest, Globe, Keyboard, Layers, Loader2, MessageSquarePlus, Monitor, Pin, PinOff, Settings, Sparkles, SquareTerminal, Type, X, XCircle } from "lucide-react";
import { ChatWorkspaceContext, LOCAL_CHAT } from "../ChatMode/ChatWorkspaceContext";
import { memo, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { TOOL_ICONS } from "../tool-icons";
import { CLOSE_ARCHIVE_TAB_EVENT, CLOSE_TAB_EVENT, closeAndArchiveTabs, closeTabsGuarded, diffDocumentPath, requestNewFile } from "../../lib/editor-actions";
import { archiveMenuTabIds, archiveTabIds, canArchiveTabs } from "../../lib/editor-archive";
import { Network } from "lucide-react";
import { openNewOrchestrator, useOrchestratorAvailability } from "../../lib/orchestrator";
import { managedChat } from "../../lib/orchestrator-lifecycle";
import { openNewAgentChat, reuseEditorTab } from "../../lib/reuse-editor-tab";
import { PROJECT_DROP_EVENT, projectTabDrop, type ProjectDrop } from "../../lib/agent-context";
import { cn } from "../../lib/cn";
import { fileName, filePath, sameProject } from "../../lib/paths";
import { save } from "@tauri-apps/plugin-dialog";
import { useActiveProject } from "../../lib/stores/projects";
import { openFiles } from "../../lib/standalone";
import { createFile } from "../../lib/workbench-client";
import { activityKey, chatStatus } from "../../lib/agent-activity";
import { agentSessions } from "../../lib/agent-client";
import { chatLabel, NEW_AGENT_CONVERSATION } from "../../lib/agent-summary";
import { useApprovalChats } from "../../lib/agent/use-approval-chats";
import { AgentApprovalIcon } from "../Agent/AgentApprovalIcon";
import { useQuestionChats } from "../../lib/agent/use-question-chats";
import { AgentQuestionIcon } from "../Agent/AgentQuestionIcon";
import { usePlanChats } from "../../lib/agent/use-plan-chats";
import { AgentPlanIcon } from "../Agent/AgentPlanIcon";
import { sessionKey, useAgents } from "../../lib/stores/agents";
import { useFileErrors } from "../../lib/monaco/errors";
import { activeTabOf, isExternalFile, MAX_GROUPS, tabTitle, useDocumentSlice, useEditor, type Group, type Tab } from "../../lib/stores/editor";
import { useRailStripDropIndex } from "../../lib/rail-drag";
import { openBrowserWindow, startTabGesture, useTabDraggingId, useTabStripDropIndex } from "../../lib/tab-drag";
import { useTerminalStripDropIndex } from "../../lib/terminal-drag";
import { domId, messageOf } from "../../lib/tree";
import { useSettings } from "../../lib/stores/settings";
import { showToast } from "../../lib/stores/toasts";
import { AgentBrandIcon, hasAgentBrand } from "../Agent/AgentBrandIcon";
import { computerUseInAction } from "../../lib/computer-use";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
import { TerminalShellControl } from "../Panels/TerminalPanel/TerminalShellControl";
import { FileIcon } from "./FileIcon";
import { Dialog } from "../Dialogs/Dialog";
import { Button } from "../Button";

type Props = {
  group: Group;
  focused: boolean;
  project: string;
  onReveal: (path: string) => void;
};

function TabIcon({ tab, status }: { tab: Tab; status?: ReturnType<typeof chatStatus> }) {
  const id = domId(status ? "editor-tab-status" : "editor-tab-icon", tab.id);
  switch (tab.kind) {
    case "plan":
      return <FileIcon id={id} path={tabTitle(tab)} size={13} />;
    case "file":
      return <FileIcon id={id} path={tab.path} size={13} />;
    case "changes":
    case "diff":
      return <GitCompare id={id} size={13} strokeWidth={1.75} className="shrink-0 text-amber-300" />;
    case "graph":
      return <GitGraph id={id} size={13} strokeWidth={1.75} className="shrink-0 text-violet-300" />;
    case "prs":
      return <GitPullRequest id={id} size={13} strokeWidth={1.75} className="shrink-0 text-emerald-300" />;
    case "stash":
      return <Layers id={id} size={13} strokeWidth={1.75} className="shrink-0 text-sky-300" />;
    case "settings":
      return <Settings id={id} size={13} strokeWidth={1.75} className="shrink-0 text-zinc-300" />;
    case "docs":
      return <CircleHelp id={id} size={13} strokeWidth={1.75} className="shrink-0 text-sky-300" />;
    case "shortcuts":
      return <Keyboard id={id} size={13} strokeWidth={1.75} className="shrink-0 text-zinc-300" />;
    case "apiChat":
      return <MessageSquare id={id} size={13} className="shrink-0 text-sky-300" />;
    case "agent":
      if (tab.session.startsWith("orchestrator-")) return <Network id={id} size={14} />;
      if (status) {
        const Icon = status.kind === "running" ? Loader2 : status.kind === "attention" ? CircleAlert : status.kind === "failure" ? CircleX : status.kind === "cancelled" ? CircleSlash : status.kind === "done" ? CircleCheck : CircleDashed;
        const tone = status.kind === "running" ? "text-violet-300" : status.kind === "attention" ? "text-amber-300" : status.kind === "failure" ? "text-red-300" : status.kind === "cancelled" ? "text-zinc-500" : status.kind === "done" ? "text-emerald-400" : "text-zinc-600";
        return <Icon id={id} size={13} className={cn("shrink-0", tone, status.kind === "running" && "animate-spin")} aria-label={status.label} />;
      }
      return hasAgentBrand(tab.agent) ? (
        <AgentBrandIcon id={id} agent={tab.agent} className="size-[13px]" />
      ) : (
        <Sparkles id={id} size={13} strokeWidth={1.75} className="shrink-0 text-violet-300" />
      );
    case "browser":
      return <Globe id={id} size={13} strokeWidth={1.75} className="shrink-0 text-sky-300" />;
    case "terminal":
      return <SquareTerminal id={id} size={13} strokeWidth={1.75} className={cn("shrink-0", tab.exited ? "text-zinc-600" : "text-emerald-400")} />;
    case "view": {
      const Icon = TOOL_ICONS[tab.tool];
      return <Icon id={id} size={13} strokeWidth={1.75} className="shrink-0 text-zinc-300" />;
    }
    case "skill": {
      const Icon = TOOL_ICONS.skills;
      return <Icon id={id} size={13} strokeWidth={1.75} className="shrink-0 text-amber-300" />;
    }
  }
}

function tabPath(tab: Tab, project: string) {
  if (tab.kind === "file") return tab.path;
  if (tab.kind === "diff") return diffDocumentPath(tab, project);
  return null;
}

function tabHoverTitle(tab: Tab, title: string, path: string | null, iconOnly: boolean) {
  if (tab.kind === "terminal") return iconOnly ? `${title}\n${tab.cwd}` : tab.cwd;
  if (tab.kind === "agent") return tab.session ? `${title} - ${tab.session}` : title;
  return path ?? title;
}

/** Reserve the new chat split button and the fade tabs slide under. */
const TAB_PIN_WIDTH = "4rem";
const tabTool = "rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40";

function revealTab(groupId: string, tabId: string) {
  const scroller = document.getElementById(`editor-tabs-scroll-${groupId}`);
  const tab = document.getElementById(domId("editor-tab", tabId));
  const pin = document.getElementById(`editor-tab-new-pin-${groupId}`);
  if (!scroller || !(tab instanceof HTMLElement)) return;
  const reserve = pin?.getBoundingClientRect().width ?? 0;
  const tabRect = tab.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const viewRight = view.right - reserve;
  if (tabRect.left < view.left) scroller.scrollLeft -= view.left - tabRect.left;
  else if (tabRect.right > viewRight) scroller.scrollLeft += tabRect.right - viewRight;
}

function addChat(group: Group) {
  const editor = useEditor.getState();
  const active = group.active ? editor.tabs[group.active] : undefined;
  const agent = active?.kind === "agent" ? active.agent : useAgents.getState().active.agent;
  const id = openNewAgentChat(agent, group.id);
  if (!id) return;
  const show = (attempt: number) => {
    if (!document.getElementById(domId("editor-tab", id)) && attempt < 4) {
      requestAnimationFrame(() => show(attempt + 1));
      return;
    }
    revealTab(group.id, id);
  };
  requestAnimationFrame(() => show(0));
}

function useChatLabels(project: string, tabs: Record<string, Tab>) {
  const activeAgent = useAgents(state => state.project && sameProject(state.project, project) ? state.active.agent : null);
  const sessions = useAgents(state => state.sessions);
  const loading = useAgents(state => state.sessionsLoading);
  const stamp = useAgents(state => state.summaryStamp);
  // The store clears sessions on provider changes. Keep open titles through both reloads.
  const openKey = JSON.stringify(Object.values(tabs).filter(tab => tab.kind === "agent")
    .map(tab => [tab.agent, tab.session]).sort());
  const open = useMemo(() => JSON.parse(openKey) as [string, string][], [openKey]);
  const [cache, setCache] = useState<{ project: string; labels: Map<string, string> }>();
  // A placeholder isn't a title: it must not mask or replace a saved label.
  const live = useMemo(() => {
    const labels = new Map<string, string>();
    for (const session of sessions) {
      const label = chatLabel(session);
      if (label !== NEW_AGENT_CONVERSATION) labels.set(session.name, label);
    }
    return labels;
  }, [sessions]);
  useEffect(() => {
    setCache(previous => {
      const labels = new Map<string, string>();
      for (const [agent, session] of open) {
        const key = sessionKey(agent, session);
        const current = agent === activeAgent ? live.get(session) : undefined;
        const label = current ?? (previous?.project === project ? previous.labels.get(key) : undefined);
        if (label !== undefined) labels.set(key, label);
      }
      return { project, labels };
    });
  }, [project, open, activeAgent, live]);

  // Restored tabs can be absent from the active provider's open-only list.
  // Wait for that list, then resolve only missing titles from the same records as History.
  const missingKey = JSON.stringify(open.filter(([agent, session]) =>
    agent !== activeAgent || (!loading && !live.has(session))));
  useEffect(() => {
    if (!activeAgent) return;
    const missing = JSON.parse(missingKey) as typeof open;
    if (!missing.length) return;
    let cancelled = false;
    const agents = new Set(missing.map(([agent]) => agent));
    const keys = new Set(missing.map(([agent, session]) => sessionKey(agent, session)));
    const labels = new Map<string, string>();
    void Promise.all([...agents].map(async agent => {
      const listed = await agentSessions(project, agent, true).catch(() => []);
      for (const session of listed) {
        const key = sessionKey(agent, session.name);
        if (!keys.has(key)) continue;
        const label = chatLabel(session);
        // A fresh empty record also confirms a name was cleared on a draft.
        if (label !== NEW_AGENT_CONVERSATION || session.empty) labels.set(key, label);
      }
    })).then(() => {
      if (cancelled || !labels.size) return;
      setCache(previous => {
        if (previous?.project !== project) return previous;
        const merged = new Map(previous.labels);
        for (const [key, label] of labels) merged.set(key, label);
        return { project, labels: merged };
      });
    });
    return () => { cancelled = true; };
  }, [project, activeAgent, missingKey, stamp]);

  return (tab: Extract<Tab, { kind: "agent" }>) => {
    const label = tab.agent === activeAgent ? live.get(tab.session) : undefined;
    const cached = cache?.project === project ? cache.labels.get(sessionKey(tab.agent, tab.session)) : undefined;
    return label ?? cached ?? chatLabel({ name: tab.session });
  };
}

type TabItemProps = {
  iconOnly: boolean;
  revealNamesOnHover: boolean;
  tabStyle: import("../../../../types/git").TabStyle;
  title: string;
  hasApproval: boolean;
  hasQuestion: boolean;
  hasPlan: boolean;
  tab: Tab;
  groupId: string;
  active: boolean;
  selected: boolean;
  project: string;
  dropBefore: boolean;
  dropAfter: boolean;
  dragging: boolean;
  onSelectTab: (tabId: string, event: PointerEvent) => void;
  onOpenMenu: (tabId: string, x: number, y: number) => void;
  onRequestClose: (tabIds: string[]) => void;
  onRequestCloseAndArchive: (tabIds: string[]) => void;
  archiveIds: string[];
};

const EditorTabItem = memo(function EditorTabItem(props: TabItemProps) {
  const { tab, project, title, iconOnly } = props;
  const path = tabPath(tab, project);
  const external = tab.kind === "file" && isExternalFile(project, tab.path);
  const tooltip = external ? `${path}\nOutside this project. This tab will not reopen with the project.` : tabHoverTitle(tab, title, path, iconOnly);
  const errorCount = useFileErrors(files => tab.kind === "file" ? files[project + "\0" + tab.path]?.errors.length : 0);
  const mark = useDocumentSlice(path, doc => doc?.deleted ? "deleted" : doc?.dirty ? "dirty" : undefined);
  const byAgent = useAgents((state) => (tab.kind === "file" ? Boolean(state.changed[tab.path]) : false));
  const agentProject = useAgents((state) => (tab.kind === "agent" ? state.project : null));
  const agentRecord = useAgents((state) =>
    tab.kind === "agent" && state.project ? state.activity[activityKey(state.project, tab.agent, tab.session)] : undefined,
  );
  const agentRunning = useAgents((state) =>
    tab.kind === "agent" && state.project ? Boolean(state.states[sessionKey(tab.agent, tab.session)]?.running) : false,
  );
  const status = tab.kind === "agent" && agentProject ? chatStatus(agentRecord, undefined, agentRunning) : null;
  const computerActive = useAgents((state) =>
    tab.kind === "agent" && state.project ? computerUseInAction(state.states[sessionKey(tab.agent, tab.session)]) : false,
  );
  return <TabItemView {...props} local={props} tooltip={tooltip} external={external} errorCount={errorCount}
    mark={mark} byAgent={byAgent} status={status} computerActive={computerActive}/>;
});

type TabViewProps = Pick<TabItemProps, "iconOnly" | "revealNamesOnHover" | "tabStyle" | "title" | "hasApproval" |
  "hasQuestion" | "tab" | "active" | "onRequestClose"> & {
  local?: TabItemProps;
  onActivate?: () => void;
  tooltip: string;
  external?: boolean;
  errorCount?: number;
  mark?: "deleted" | "dirty";
  byAgent?: boolean;
  status: ReturnType<typeof chatStatus>;
  computerActive?: boolean;
};

function TabItemView({ local, tab, active, iconOnly, revealNamesOnHover, tabStyle, title, hasApproval, hasQuestion,
  onRequestClose, onActivate, tooltip, external, errorCount, mark, byAgent, status, computerActive }: TabViewProps) {
  const { selected, dropBefore, dropAfter, dragging, hasPlan } = local ?? {};
  const dirty = mark === "dirty";
  const preview = (tab.kind === "file" || tab.kind === "diff") && tab.preview;
  const pinned = Boolean(tab.pinned);
  const showPlan = hasPlan && status?.kind !== "running";
  const showBrand = tab.kind === "agent" && Boolean(hasApproval || hasQuestion || showPlan || status);
  const canArchive = local && tab.kind === "agent" && !pinned;
  const brandIcon = showBrand ? <TabIcon tab={tab} /> : null;
  const markIcon = hasApproval ? <AgentApprovalIcon id={domId("editor-tab-approval", tab.id)} size={13} /> :
    hasQuestion ? <AgentQuestionIcon id={domId("editor-tab-question", tab.id)} size={13} /> :
    showPlan ? <AgentPlanIcon id={domId("editor-tab-plan", tab.id)} size={13} /> :
    <TabIcon tab={tab} status={status} />;

  return (
    <div
      id={domId("editor-tab", tab.id)}
      role="tab"
      aria-label={external ? `${title}, temporary tab outside this project` : iconOnly ? title : undefined}
      style={{
        width: tabStyle.width || undefined,
        maxWidth: tabStyle.width ? "none" : undefined,
        fontSize: `${tabStyle.textSize / 16}rem`,
        paddingBlock: tabStyle.verticalPadding,
        paddingLeft: tabStyle.padding,
        paddingRight: iconOnly ? tabStyle.padding : Math.max(0, tabStyle.padding - 8),
      }}
      aria-selected={active || selected}
      data-tab-id={local ? tab.id : undefined}
      tabIndex={onActivate ? 0 : undefined}
      onClick={onActivate}
      onKeyDown={event => {
        if (!onActivate || event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onActivate();
        } else if (event.key === "Delete") onRequestClose([tab.id]);
      }}
      title={tooltip}
      onPointerDown={(event) => {
        if (!local) return;
        const { groupId, project, onSelectTab } = local;
        const onButton = event.target instanceof Element && event.target.closest("button");
        if (event.button === 0 && !onButton) {
          const multi = event.ctrlKey || event.metaKey || event.shiftKey;
          onSelectTab(tab.id, event);
          if (multi) return;
          useEditor.getState().activate(tab.id, groupId);
          if (tab.kind === "agent") {
            const agentState = useAgents.getState();
            if (agentState.project && sameProject(agentState.project, project)) {
              agentState.select(tab.agent, tab.session);
            }
          }
        }
        startTabGesture(event, tab.id, title);
      }}
      onDragStart={(event) => event.preventDefault()}
      onMouseDown={(event: MouseEvent) => {
        if (event.button === 1) {
          event.preventDefault();
          if (!pinned) onRequestClose([tab.id]);
        }
      }}
      onDoubleClick={(event) => {
        if (event.target instanceof Element && event.target.closest("button")) return;
        if (local) useEditor.getState().keepOpen(tab.id);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        local?.onOpenMenu(tab.id, event.clientX, event.clientY);
      }}
      className={cn(
        "editor-tab group relative flex max-w-56 min-w-0 shrink-0 cursor-pointer items-center border-r border-zinc-800/80 text-xs select-none",
        iconOnly ? "min-w-10 justify-center gap-1" : "gap-1.5 [&>svg]:size-[1.1em] [&>button.relative>svg]:size-[1em]",
        iconOnly && revealNamesOnHover && "editor-tab-hover-names hover:justify-start hover:gap-1.5 focus-within:justify-start focus-within:gap-1.5",
        active ? "editor-tab-active bg-zinc-900 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200",
        selected && "bg-sky-500/15 text-zinc-100 ring-1 ring-inset ring-sky-400/35",
        dropBefore && "editor-tab-drop-before",
        dropAfter && "editor-tab-drop-after",
        dragging && "opacity-40",
      )}
    >
      {external && (
        <span id={domId("editor-tab-external", tab.id)} aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-red-500" />
      )}
      {canArchive ? (
        <button
          id={domId("editor-tab-archive", tab.id)}
          type="button"
          title="Close and archive chat (Ctrl+Shift+W)"
          aria-label={`Close and archive ${title}`}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            local.onRequestCloseAndArchive(local.archiveIds);
          }}
          className="absolute top-0 left-0 z-10 flex size-3 items-center justify-center rounded-br text-zinc-500 opacity-0 pointer-events-none hover:bg-zinc-700/80 hover:text-zinc-100 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
        >
          <Archive id={domId("editor-tab-archive-icon", tab.id)} size={8} strokeWidth={2} />
        </button>
      ) : null}
      {brandIcon}
      {markIcon}
      {computerActive ? (
        <Monitor
          id={domId("editor-tab-computer", tab.id)}
          size={12}
          strokeWidth={1.75}
          className="shrink-0 text-sky-300"
          aria-label="Computer use in action"
        />
      ) : null}
      {(!iconOnly || revealNamesOnHover) && <span
        id={domId("editor-tab-title", tab.id)}
        className={cn(
          "truncate",
          iconOnly && revealNamesOnHover && "editor-tab-hover-title",
          tabStyle.width > 0 && "flex-1",
          preview && "italic",
          (mark === "deleted" || tab.kind === "diff") && "text-amber-200/90",
          (mark === "deleted" || (tab.kind === "terminal" && tab.exited)) && "line-through",
          tab.kind === "terminal" && tab.exited && "text-zinc-500",
        )}
      >
        {title}
      </span>}
      {errorCount ? (
        <span id={domId("editor-tab-errors", tab.id)} aria-label={`${errorCount} errors`} className="shrink-0 rounded-full bg-red-500/20 px-1.5 text-[10px] text-red-400">
          {errorCount}
        </span>
      ) : null}
      {byAgent ? (
        <Sparkles id={domId("editor-tab-agent", tab.id)} size={11} className="shrink-0 text-violet-300" aria-label="Changed by the agent" />
      ) : null}
      {pinned ? (
        <button
          id={domId("editor-tab-unpin", tab.id)}
          type="button"
          title="Unpin"
          aria-label={`Unpin ${title}`}
          onClick={(event) => {
            event.stopPropagation();
            useEditor.getState().pinTab(tab.id, false);
          }}
          className={cn("flex shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-700/70 hover:text-zinc-200",
            iconOnly ? "absolute top-0 right-0 size-3.5" : "relative ml-0.5 size-5")}
        >
          {dirty ? (
            <span id={domId("editor-tab-dirty", tab.id)} className="size-2 rounded-full bg-zinc-300 group-hover:hidden" />
          ) : null}
          <Pin id={domId("editor-tab-pin-icon", tab.id)} size={11} className={cn(dirty && "hidden group-hover:block")} />
        </button>
      ) : (
        <button
          id={domId("editor-tab-close", tab.id)}
          type="button"
          aria-label={`Close ${title}`}
          onClick={(event) => {
            event.stopPropagation();
            onRequestClose([tab.id]);
          }}
          className={cn(
            "flex shrink-0 items-center justify-center rounded hover:bg-zinc-700/70",
            iconOnly ? "absolute top-0 right-0 size-3.5" : "relative ml-0.5 size-5",
            !dirty && (iconOnly || !active) && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
          )}
        >
          {dirty ? (
            <span id={domId("editor-tab-dirty", tab.id)} className="size-2 rounded-full bg-zinc-300 group-hover:hidden" />
          ) : null}
          <X id={domId("editor-tab-close-icon", tab.id)} size={12} className={cn(dirty && "hidden group-hover:block")} />
        </button>
      )}
    </div>
  );
}

async function createTabFile(project: string, group: string, root: string | undefined, extension: "txt" | "md") {
  const current = () => {
    const editor = useEditor.getState();
    return (editor.project ?? "") === project && editor.groups.some(item => item.id === group);
  };
  try {
    const defaultPath = `Untitled.${extension}`;
    if (!root) {
      const path = await save({
        title: "Save As", defaultPath,
        filters: [{ name: extension === "md" ? "Markdown" : "Text", extensions: [extension] }],
      });
      if (!path || !current()) return;
      const name = fileName(path);
      await createFile(path.slice(0, -name.length), name);
      if (current()) await openFiles([path], "agent");
      return;
    }
    for (let number = 1; current(); number++) {
      const name = number === 1 ? defaultPath : `Untitled ${number}.${extension}`;
      try {
        await createFile(root, name);
      } catch (error) {
        if (messageOf(error).endsWith(" already exists.")) continue;
        throw error;
      }
      if (current()) useEditor.getState().openFile(name, { group });
      return;
    }
  } catch (error) {
    showToast({ tone: "error", title: "Could not create file", message: messageOf(error) });
  }
}

type ControlledTabs = {
  entries: Array<Pick<TabViewProps, "title" | "hasApproval" | "hasQuestion" | "status" | "tooltip" | "mark"> & {
    tab: Extract<Tab, { kind: "agent" | "file" }>;
  }>;
  selected: string;
  activate: (id: string) => void;
  close: (id: string) => void;
  actions: React.ReactNode;
};

function TabStrip({ id, focused, padding, children, local }: {
  id: string; focused: boolean; padding: number; children: React.ReactNode; local?: boolean;
}) {
  return <div
    id={`editor-tabs-${id}`}
    data-tab-strip={local ? id : undefined}
    role="tablist"
    style={{ height: `calc(2.25rem + ${2 * padding}px)` }}
    className={cn("editor-tabs relative flex shrink-0 items-stretch border-b border-zinc-800 bg-zinc-950", focused && "editor-tabs-focused")}
  >{children}</div>;
}

export const EditorTabs = memo(function EditorTabs(props: Props | ControlledTabs) {
  return "entries" in props ? <ControlledEditorTabs {...props}/> : <LocalEditorTabs {...props}/>;
});

function ControlledEditorTabs({ entries, selected, activate, close, actions }: ControlledTabs) {
  const style = useSettings(state => state.tabStyle);
  const icons = useSettings(state => state.iconOnlyTabs);
  const hover = useSettings(state => state.showIconNamesOnHover);
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scroll.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected, entries.length]);
  return <TabStrip id="daemon" focused padding={style.verticalPadding}>
    <div id="editor-tabs-scroll-daemon" ref={scroll} className="editor-tabs-scroll flex min-w-0 flex-1 items-stretch overflow-x-auto overflow-y-hidden">
      {entries.map(entry => <TabItemView key={entry.tab.id} {...entry}
        active={selected === entry.tab.id} tabStyle={style} iconOnly={!style.showTitle || icons} revealNamesOnHover={hover}
        onActivate={() => activate(entry.tab.id)} onRequestClose={() => close(entry.tab.id)}/>)}
    </div>
    <div id="editor-tab-new-plate-daemon" className="flex shrink-0 items-center gap-0.5 px-1">{actions}</div>
  </TabStrip>;
}

const LocalEditorTabs = memo(function LocalEditorTabs({ group, focused, project, onReveal }: Props) {
  const unavailable = useOrchestratorAvailability();
  const root = useActiveProject()?.path;
  const iconOnlyTabs = useSettings(state => state.iconOnlyTabs);
  const showIconNamesOnHover = useSettings(state => state.showIconNamesOnHover);
  const tabStyle = useSettings(state => state.tabStyle);
  const namesHidden = iconOnlyTabs || !tabStyle.showTitle;
  const questions = useQuestionChats();
  const plans = usePlanChats();
  const approvals = useApprovalChats();
  const pickTabs = useMemo(() => {
    let source: Record<string, Tab> | undefined;
    let result: Record<string, Tab> = {};
    return (state: { tabs: Record<string, Tab> }) => {
      if (source === state.tabs) return result;
      const picked: Record<string, Tab> = {};
      for (const id of group.tabs) {
        const item = state.tabs[id];
        if (item) picked[id] = item;
      }
      source = state.tabs;
      result = picked;
      return result;
    };
  }, [group.tabs]);
  const tabs = useEditor(useShallow(pickTabs));
  const activeTab = group.active ? tabs[group.active] : undefined;
  const chatWorkspace = use(ChatWorkspaceContext);
  const apiChat = activeTab?.kind === "apiChat" && activeTab.key !== LOCAL_CHAT ? chatWorkspace : null;
  const chatTitle = useChatLabels(project, tabs);
  const groupCount = useEditor((state) => state.groups.length);
  const unpinned = (ids: string[]) => ids.filter((id) => !tabs[id]?.pinned);
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selectionAnchorRef = useRef<string | null>(null);
  const [pendingClose, setPendingClose] = useState<string | null>(null);
  const [pendingCloseRest, setPendingCloseRest] = useState<string[]>([]);
  const [pendingCloseMode, setPendingCloseMode] = useState<"close" | "archive">("close");
  const dragTabId = useTabDraggingId();
  const tabStripDrop = useTabStripDropIndex(group.id);
  const railStripDrop = useRailStripDropIndex(group.id);
  const terminalStripDrop = useTerminalStripDropIndex(group.id);
  const stripDrop = tabStripDrop ?? railStripDrop ?? terminalStripDrop;
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.length === 0) return prev;
      const valid = prev.filter((id) => group.tabs.includes(id));
      return valid.length === prev.length ? prev : valid;
    });
  }, [group.tabs]);

  useEffect(() => {
    if (selectedIds.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedIds([]);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedIds.length]);

  const handleSelectTab = useCallback(
    (tabId: string, event: PointerEvent) => {
      if (event.shiftKey) {
        const anchor = selectionAnchorRef.current;
        const from = group.tabs.indexOf(anchor && group.tabs.includes(anchor) ? anchor : group.active ?? tabId);
        const to = group.tabs.indexOf(tabId);
        if (from >= 0 && to >= 0) {
          const start = Math.min(from, to);
          const end = Math.max(from, to);
          setSelectedIds(group.tabs.slice(start, end + 1));
          return;
        }
      }
      if (event.ctrlKey || event.metaKey) {
        selectionAnchorRef.current = tabId;
        setSelectedIds((prev) => {
          const base = prev.length > 0 ? prev : group.active && group.tabs.includes(group.active) ? [group.active] : [];
          const next = base.includes(tabId) ? base.filter((id) => id !== tabId) : [...base, tabId];
          return next.length <= 1 && next[0] === group.active ? [] : next;
        });
        return;
      }
      selectionAnchorRef.current = tabId;
      setSelectedIds((prev) => (prev.length === 0 ? prev : []));
    },
    [group.active, group.tabs],
  );

  const menuTab = menu ? tabs[menu.tabId] : null;
  const agentTabIds: string[] = [];
  const nonAgentTabIds: string[] = [];
  if (menuTab) {
    for (const id of group.tabs) {
      const tab = tabs[id];
      if (!tab || tab.pinned) continue;
      if (tab.kind === "agent") agentTabIds.push(id);
      else nonAgentTabIds.push(id);
    }
  }
  const menuPath = menuTab ? tabPath(menuTab, project) : null;
  const chat = useEditor((state) => {
    const active = menu && activeTabOf(state);
    return active?.kind === "agent" && active.id !== menu?.tabId ? active : null;
  });
  let attachment: ProjectDrop | null = null;
  if (chat && menuTab && project) {
    if (menuTab.kind === "agent") {
      attachment = {
        kind: "chat",
        chat: { project, agent: menuTab.agent, session: menuTab.session, title: chatTitle(menuTab) },
      };
    } else if (menuPath || (menuTab.kind === "browser" && menuTab.url)) {
      attachment = projectTabDrop(menuTab, menuPath ? filePath(project, menuPath) : null, tabTitle(menuTab));
    }
  }
  const addToChat = () => {
    if (!chat || !attachment || activeTabOf(useEditor.getState()) !== chat || useAgents.getState().project !== project) return;
    const host = document.getElementById(domId("editor-agent-host", chat.id));
    host?.querySelector("[data-agent-composer]")?.dispatchEvent(
      new CustomEvent<ProjectDrop>(PROJECT_DROP_EVENT, { detail: attachment }),
    );
  };
  const closeMenu = () => setMenu(null);
  const run = (work: () => void) => () => {
    closeMenu();
    work();
  };
  const openMenu = useCallback((tabId: string, x: number, y: number) => {
    setSelectedIds((prev) => (prev.includes(tabId) ? prev : []));
    setMenu({ tabId, x, y });
  }, []);
  const requestCloseTabs = useCallback((tabIds: string[]) => {
    const agentState = useAgents.getState();
    const editorTabs = useEditor.getState().tabs;
    const runningId = tabIds.find((id) => {
      const tab = editorTabs[id];
      if (tab?.kind === "agent" && managedChat(tab.session)) return false;
      return Boolean(agentState.project && tab?.kind === "agent" && agentState.states[sessionKey(tab.agent, tab.session)]?.running);
    });
    if (runningId) {
      setPendingCloseMode("close");
      setPendingClose(runningId);
      setPendingCloseRest(tabIds.filter((id) => id !== runningId));
      return;
    }
    void closeTabsGuarded(tabIds);
  }, []);
  const requestCloseAndArchiveTabs = useCallback((tabIds: string[]) => {
    const targets = tabIds.filter((id) => !useEditor.getState().tabs[id]?.pinned);
    if (targets.length === 0) return;
    const closing = new Set(targets);
    setSelectedIds((prev) => prev.filter((id) => !closing.has(id)));
    const agentState = useAgents.getState();
    const editorTabs = useEditor.getState().tabs;
    const runningId = targets.find((id) => {
      const tab = editorTabs[id];
      if (tab?.kind === "agent" && managedChat(tab.session)) return false;
      return Boolean(agentState.project && tab?.kind === "agent" && agentState.states[sessionKey(tab.agent, tab.session)]?.running);
    });
    if (runningId) {
      setPendingCloseMode("archive");
      setPendingClose(runningId);
      setPendingCloseRest(targets.filter((id) => id !== runningId));
      return;
    }
    void closeAndArchiveTabs(targets);
  }, []);
  const requestCloseRef = useRef(requestCloseTabs);
  requestCloseRef.current = requestCloseTabs;
  const requestCloseAndArchiveRef = useRef(requestCloseAndArchiveTabs);
  requestCloseAndArchiveRef.current = requestCloseAndArchiveTabs;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;

  const closePendingTab = async (stopAgent: boolean) => {
    const tab = pendingClose ? useEditor.getState().tabs[pendingClose] : null;
    const rest = pendingCloseRest;
    const mode = pendingCloseMode;
    setPendingClose(null);
    setPendingCloseRest([]);
    if (!tab) return;
    const agentProject = useAgents.getState().project;
    if (stopAgent && agentProject && tab.kind === "agent") {
      await useAgents.getState().stopChat(agentProject, tab.agent, tab.session);
    }
    if (mode === "archive") {
      await closeAndArchiveTabs([tab.id]);
      if (rest.length > 0) requestCloseAndArchiveTabs(rest);
    } else {
      await closeTabsGuarded([tab.id]);
      if (rest.length > 0) requestCloseTabs(rest);
    }
  };

  useEffect(() => {
    const onCloseRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ groupId: string }>).detail;
      if (detail?.groupId !== group.id) return;
      const state = useEditor.getState();
      const currentGroup = state.groups.find((item) => item.id === group.id);
      if (!currentGroup) return;
      const selected = currentGroup.tabs.filter((id) => selectedIdsRef.current.includes(id));
      const targets = (selected.length ? selected : currentGroup.active ? [currentGroup.active] : [])
        .filter((id) => state.tabs[id] && !state.tabs[id].pinned);
      if (targets.length) requestCloseRef.current(targets);
    };
    const onCloseArchiveRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ groupId: string }>).detail;
      if (detail?.groupId !== group.id) return;
      const state = useEditor.getState();
      const currentGroup = state.groups.find((item) => item.id === group.id);
      if (!currentGroup) return;
      const targets = archiveTabIds(currentGroup.tabs, selectedIdsRef.current, currentGroup.active, state.tabs);
      if (canArchiveTabs(targets, state.tabs)) {
        requestCloseAndArchiveRef.current(targets);
      }
    };
    window.addEventListener(CLOSE_TAB_EVENT, onCloseRequest);
    window.addEventListener(CLOSE_ARCHIVE_TAB_EVENT, onCloseArchiveRequest);
    return () => {
      window.removeEventListener(CLOSE_TAB_EVENT, onCloseRequest);
      window.removeEventListener(CLOSE_ARCHIVE_TAB_EVENT, onCloseArchiveRequest);
    };
  }, [group.id]);

  useLayoutEffect(() => {
    if (group.active) revealTab(group.id, group.active);
  }, [group.id, group.active, group.tabs, iconOnlyTabs, tabStyle]);

  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = scrollRef.current;
    if (!strip) return;
    const onWheel = (event: WheelEvent) => {
      if (event.shiftKey || event.ctrlKey || event.metaKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      if (strip.scrollWidth <= strip.clientWidth) return;
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? strip.clientWidth
        : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      strip.scrollLeft += event.deltaY * unit;
    };
    strip.addEventListener("wheel", onWheel, { passive: false });
    return () => strip.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <TabStrip id={group.id} focused={focused} padding={tabStyle.verticalPadding} local>
      <div id={`editor-tabs-scroll-${group.id}`} ref={scrollRef} className="editor-tabs-scroll flex min-w-0 flex-1 items-stretch overflow-x-auto overflow-y-hidden">
        {group.tabs.map((tabId, index) => {
          const tab = tabs[tabId];
          if (!tab) return null;
          return (
            <EditorTabItem
              key={tabId}
              tabStyle={tabStyle}
              iconOnly={!tabStyle.showTitle || (iconOnlyTabs && (tab.kind === "apiChat" || tab.kind === "agent" || tab.kind === "terminal" || tab.kind === "browser" || tab.kind === "settings"))}
              revealNamesOnHover={showIconNamesOnHover}
              title={tab.kind === "agent" ? chatTitle(tab) : tabTitle(tab)}
              hasApproval={tab.kind === "agent" && approvals.includes(activityKey(project, tab.agent, tab.session))}
              hasQuestion={tab.kind === "agent" && questions.includes(activityKey(project, tab.agent, tab.session))}
              hasPlan={tab.kind === "agent" && plans.includes(activityKey(project, tab.agent, tab.session))}
              tab={tab}
              groupId={group.id}
              active={group.active === tabId}
              selected={selectedSet.has(tabId)}
              project={project}
              dropBefore={stripDrop === index}
              dropAfter={stripDrop === index + 1 && index === group.tabs.length - 1}
              dragging={dragTabId === tabId}
              onSelectTab={handleSelectTab}
              onOpenMenu={openMenu}
              onRequestClose={requestCloseTabs}
              onRequestCloseAndArchive={requestCloseAndArchiveTabs}
              archiveIds={selectedSet.has(tabId) && selectedIds.length > 1 ? unpinned(selectedIds) : [tabId]}
            />
          );
        })}
        <div id={`editor-tabs-filler-${group.id}`} className="min-w-8 flex-1" onDoubleClick={() => requestNewFile()} />
        <div id={`editor-tabs-end-${group.id}`} className="shrink-0" style={{ width: TAB_PIN_WIDTH }} />
      </div>
      <div id={`editor-tab-new-pin-${group.id}`} className="pointer-events-none absolute top-0 right-0 bottom-0.5 z-10 flex" style={{ width: TAB_PIN_WIDTH }}>
        <div id={`editor-tab-new-fade-${group.id}`} className="w-4 shrink-0 bg-gradient-to-r from-transparent to-zinc-950" />
        <div id={`editor-tab-new-plate-${group.id}`} className="pointer-events-auto flex min-w-0 flex-1 items-center justify-end gap-0.5 bg-zinc-950 pr-1">
          <TerminalShellControl
            id={`editor-tab-new-${group.id}`}
            label={apiChat ? "New API chat" : "New agent chat"}
            menuLabel="New tab"
            disabled={!project && !apiChat}
            icon={<MessageSquarePlus id={`editor-tab-new-icon-${group.id}`} size={14} strokeWidth={1.75} />}
            buttonClassName={cn(tabTool, "flex items-center gap-1 text-xs")}
            chevronClassName={cn(tabTool, "p-0.5")}
            onOpen={apiChat ? () => apiChat.newChat(group.id) : () => addChat(group)}
            menuActions={[
              ...project ? [
              { id: `editor-tab-chat-${group.id}`, icon: <MessageSquarePlus />, label: "New agent chat", run: () => addChat(group) },
              { id: `editor-tab-orchestrator-${group.id}`, icon: <Network />, label: "New Orchestrator", disabled: !!unavailable, title: unavailable, run: () => void openNewOrchestrator(group.id) },
              ] : [],
              ...chatWorkspace ? [
              { id: `editor-tab-api-chat-${group.id}`, icon: <MessageSquarePlus />, label: "New API chat", run: () => chatWorkspace.newChat(group.id) },
              ] : [],
              ...project ? [
              { id: `editor-tab-browser-${group.id}`, icon: <Globe />, label: "Browser", run: () => {
                if (!reuseEditorTab(group.id, { kind: "browser" })) useEditor.getState().openBrowser("", { group: group.id });
              } },
              { id: `editor-tab-terminal-${group.id}`, icon: <SquareTerminal />, label: "Terminal", run: () => {
                if (!reuseEditorTab(group.id, { kind: "terminal" })) useEditor.getState().openTerminal(project, { group: group.id });
              } },
              ] : [],
              { id: `editor-tab-text-${group.id}`, icon: <FileIcon id={`editor-tab-text-icon-${group.id}`} path="Untitled.txt" />,
                label: "New Text File", run: () => void createTabFile(project, group.id, root, "txt") },
              { id: `editor-tab-markdown-${group.id}`, icon: <FileIcon id={`editor-tab-markdown-icon-${group.id}`} path="Untitled.md" />,
                label: "New Markdown File", run: () => void createTabFile(project, group.id, root, "md") },
            ]}
            onChoose={shell => {
              if (!reuseEditorTab(group.id, { kind: "terminal", shell: shell.id })) {
                useEditor.getState().openTerminal(project, { group: group.id, shell: shell.id, title: shell.label });
              }
            }}
          />
        </div>
      </div>
      {menu && menuTab ? (
        <ContextMenu id="editor-tab-menu" label="Tab actions" x={menu.x} y={menu.y} onClose={closeMenu}>
          {attachment && (
            <ContextMenuItem id="editor-tab-menu-add-to-chat" icon={<MessageSquarePlus />} label="Add to Chat" onClick={run(addToChat)} />
          )}
          <ContextMenuItem id="editor-tab-menu-close" icon={<X />} label="Close" trailing={<Kbd text="Ctrl+W" />} onClick={run(() => requestCloseTabs([menu.tabId]))} />
          {(() => {
            const selectedTargets = archiveMenuTabIds(menu.tabId, selectedIds, tabs);
            return (
              <ContextMenuItem
                id="editor-tab-menu-close-archive-selected"
                icon={<Archive />}
                label={selectedTargets.length > 1 ? `Close and Archive Selected (${selectedTargets.length})` : "Close and Archive Selected"}
                trailing={<Kbd text="Ctrl+Shift+W" />}
                disabled={!canArchiveTabs(selectedTargets, tabs)}
                onClick={run(() => requestCloseAndArchiveTabs(selectedTargets))}
              />
            );
          })()}
          <ContextMenuItem
            id="editor-tab-menu-close-others"
            icon={<UnfoldHorizontal />}
            label="Close others"
            disabled={unpinned(group.tabs.filter((id) => id !== menu.tabId)).length === 0}
            onClick={run(() => requestCloseTabs(unpinned(group.tabs.filter((id) => id !== menu.tabId))))}
          />
          <ContextMenuItem
            id="editor-tab-menu-close-left"
            icon={<ArrowLeftToLine />}
            label="Close to the left"
            disabled={unpinned(group.tabs.slice(0, Math.max(0, group.tabs.indexOf(menu.tabId)))).length === 0}
            onClick={run(() => requestCloseTabs(unpinned(group.tabs.slice(0, Math.max(0, group.tabs.indexOf(menu.tabId))))))}
          />
          <ContextMenuItem
            id="editor-tab-menu-close-right"
            icon={<ArrowRightToLine />}
            label="Close to the right"
            disabled={unpinned(group.tabs.slice(group.tabs.indexOf(menu.tabId) + 1)).length === 0}
            onClick={run(() => requestCloseTabs(unpinned(group.tabs.slice(group.tabs.indexOf(menu.tabId) + 1))))}
          />
          <ContextMenuItem
            id="editor-tab-menu-close-saved"
            icon={<FileCheck />}
            label="Close saved"
            onClick={run(() => {
              const state = useEditor.getState();
              requestCloseTabs(
                unpinned(group.tabs).filter((id) => {
                  const tab = state.tabs[id];
                  const path = tab ? tabPath(tab, project) : null;
                  return !path || !state.docs[path]?.dirty;
                }),
              );
            })}
          />
          <ContextMenuItem
            id="editor-tab-menu-close-non-agent"
            icon={<FileX />}
            label="Close non-agent tabs"
            disabled={nonAgentTabIds.length === 0}
            onClick={run(() => requestCloseTabs(nonAgentTabIds))}
          />
          <ContextMenuItem
            id="editor-tab-menu-close-agent"
            icon={<MessageSquareX />}
            label="Close agent tabs"
            disabled={agentTabIds.length === 0}
            onClick={run(() => requestCloseTabs(agentTabIds))}
          />
          <ContextMenuItem id="editor-tab-menu-close-all" icon={<XCircle />} label="Close all" onClick={run(() => requestCloseTabs(unpinned(group.tabs)))} />
          <ContextMenuSeparator id="editor-tab-menu-separator-1" />
          <ContextMenuItem
            id="editor-tab-menu-icon-only"
            icon={<Layers />}
            disabled={!tabStyle.showTitle}
            label={iconOnlyTabs ? "Show tab names" : "Use icon-only tabs"}
            onClick={run(() => {
              void useSettings.getState().saveIconOnlyTabs(!iconOnlyTabs).catch(error => {
                showToast({ tone: "error", title: "Could not save tab appearance", message: messageOf(error) });
              });
            })}
          />
          <ContextMenuItem
            id="editor-tab-menu-hover-names"
            icon={<Type />}
            disabled={!namesHidden}
            label="Show Icon names on hover"
            trailing={showIconNamesOnHover ? <Check id="editor-tab-menu-hover-names-check" className="size-3.5 text-zinc-300" /> : null}
            onClick={run(() => {
              void useSettings.getState().saveShowIconNamesOnHover(!showIconNamesOnHover).catch(error => {
                showToast({ tone: "error", title: "Could not save tab appearance", message: messageOf(error) });
              });
            })}
          />
          {menuTab.kind === "browser" && (
            <ContextMenuItem id="editor-tab-menu-detach" icon={<FolderSearch />} label="Open in New Window"
              onClick={run(() => openBrowserWindow(menu.tabId))} />
          )}
          {menuTab.pinned ? (
            <ContextMenuItem id="editor-tab-menu-unpin" icon={<PinOff />} label="Unpin" onClick={run(() => useEditor.getState().pinTab(menu.tabId, false))} />
          ) : (
            <ContextMenuItem id="editor-tab-menu-pin" icon={<Pin />} label="Pin" onClick={run(() => useEditor.getState().pinTab(menu.tabId, true))} />
          )}
          {(menuTab.kind === "file" || menuTab.kind === "diff") && menuTab.preview ? (
            <ContextMenuItem id="editor-tab-menu-keep" icon={<Pin />} label="Keep open" onClick={run(() => useEditor.getState().keepOpen(menu.tabId))} />
          ) : null}
          <ContextMenuItem
            id="editor-tab-menu-split"
            icon={<Columns2 />}
            label="Split right"
            disabled={groupCount >= MAX_GROUPS}
            onClick={run(() => {
              const state = useEditor.getState();
              state.activate(menu.tabId, group.id);
              state.splitRight();
            })}
          />
          {menuTab.kind === "agent" && menuTab.session ? (
            <>
              <ContextMenuSeparator id="editor-tab-menu-separator-agent" />
              <ContextMenuItem
                id="editor-tab-menu-copy-chat-id"
                icon={<Copy />}
                label="Copy chat ID"
                onClick={run(() => {
                  const sessionId = menuTab.session;
                  void navigator.clipboard.writeText(sessionId).then(
                    () => showToast({ tone: "success", title: "Copied chat ID", message: sessionId, duration: 2500 }),
                    (error) => showToast({ tone: "error", title: "Could not copy chat ID", message: messageOf(error) }),
                  );
                })}
              />
            </>
          ) : null}
          {menuPath !== null ? (
            <>
              <ContextMenuSeparator id="editor-tab-menu-separator-2" />
              <ContextMenuItem
                id="editor-tab-menu-copy-path"
                icon={<Copy />}
                label="Copy path"
                onClick={run(() => void navigator.clipboard.writeText(filePath(project, menuPath)))}
              />
              {!isExternalFile(project, menuPath) && (
                <>
                  <ContextMenuItem
                    id="editor-tab-menu-copy-relative"
                    icon={<Copy />}
                    label="Copy relative path"
                    onClick={run(() => void navigator.clipboard.writeText(menuPath))}
                  />
                  <ContextMenuItem id="editor-tab-menu-reveal" icon={<FolderSearch />} label="Reveal in Explorer" onClick={run(() => onReveal(menuPath))} />
                </>
              )}
              {menuTab.kind === "diff" ? (
                <ContextMenuItem id="editor-tab-menu-open-file" icon={<FileIcon id="editor-tab-menu-open-file-glyph" path={menuPath} />} label="Open file" onClick={run(() => useEditor.getState().openFile(menuPath))} />
              ) : null}
            </>
          ) : null}
        </ContextMenu>
      ) : null}
      <Dialog id={`editor-tab-running-close-${group.id}`} title="Agent is running" open={Boolean(pendingClose)} onClose={() => setPendingClose(null)}>
        <p id={`editor-tab-running-close-message-${group.id}`} className="text-sm text-zinc-300">
          {pendingCloseMode === "archive"
            ? "Archiving this chat will stop the Agent and remove it from active chats."
            : "Closing this tab will not stop the Agent from running."}
        </p>
        <div id={`editor-tab-running-close-actions-${group.id}`} className="mt-4 flex justify-end gap-2">
          <Button id={`editor-tab-running-close-cancel-${group.id}`} variant="ghost" onClick={() => setPendingClose(null)}>Cancel</Button>
          {pendingCloseMode === "archive" ? (
            <Button id={`editor-tab-running-close-archive-${group.id}`} variant="destructive" autoFocus onClick={() => void closePendingTab(true)}>Stop Agent and Archive</Button>
          ) : (
            <>
              <Button id={`editor-tab-running-close-stop-${group.id}`} variant="destructive" onClick={() => void closePendingTab(true)}>Stop Agent and Close</Button>
              <Button id={`editor-tab-running-close-keep-${group.id}`} variant="secondary" autoFocus onClick={() => void closePendingTab(false)}>Close tab</Button>
            </>
          )}
        </div>
      </Dialog>
    </TabStrip>
  );
});

function Kbd({ text }: { text: string }) {
  return (
    <span id={`kbd-${text.replace(/\W+/g, "-").toLowerCase()}`} className="text-[0.85em] text-zinc-500">
      {text}
    </span>
  );
}
