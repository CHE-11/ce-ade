import { sessionSummary } from "../lib/agent/session-summary";
import { useWaitingCount } from "../lib/agent/waiting-requests";
import { AppWindow, ArrowLeftRight, Check, GitBranch, GripVertical, CircleHelp, Keyboard, LayoutDashboard, PanelBottom, RotateCcw, Settings, Workflow, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { cn } from "../lib/cn";
import { keybindingLabel } from "../lib/commands";
import { dropRailTool, editorDropAt, getRailDrag, setRailDrag, useRailDrag, type RailHover } from "../lib/rail-drag";
import { shortcutBinding } from "../lib/shortcuts";
import { useAgents } from "../lib/stores/agents";
import { useEditor } from "../lib/stores/editor";
import { isEditorTool, isRailLauncher, isToolId, otherSide, railBandItems, TOOL_LABELS, toolIsShowing, useLayout, type RailAction, type RailEntry, type RailBand, type RailItem, type RailLauncher, type SideId, type ToolId } from "../lib/stores/layout";
import { useActiveProject } from "../lib/stores/projects";
import { useSettings } from "../lib/stores/settings";
import { useSentSkillCount } from "../lib/stores/skills";
import { selectedAgent, useConnect } from "../lib/stores/connect";
import { useAgentRuns } from "../lib/connect/runs";
import { useRunningTaskCount, useTaskCount } from "../lib/stores/tasks";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "./ContextMenu";
import sidekickRobot from "./Panels/SidekickPanel/sidekick-robot.svg";
import { RailLabelsSwitch } from "./RailLabelsSwitch";
import { TOOL_ICONS } from "./tool-icons";

type Props = {
  side: SideId;
  changedFiles: number;
  onOpenDashboard?: () => void;
  onOpenSettings?: () => void;
  onOpenDocs?: () => void;
};

const BINDING_IDS: Partial<Record<ToolId, string>> = {
  terminal: "toggle-terminal",
  explorer: "show-explorer",
  search: "search-files",
  codeGraph: "show-code-graph",
  pullRequests: "show-pull-requests",
  issues: "show-issues",
  skills: "show-skills",
  history: "show-history",
  sidekick: "show-sidekick",
  logs: "show-logs",
  usage: "show-ai-usage",
  models: "show-models",
  runaway: "show-runaway",
  connect: "show-connect",
  endpointer: "show-endpointer",
};

const railCaption = "line-clamp-2 w-full min-w-0 px-1 py-0.5 text-center text-[8px] leading-[1.15] [overflow-wrap:anywhere]";

function railButtonClass(labels: boolean) {
  return cn(
    "relative flex cursor-pointer items-center justify-center text-zinc-500 transition-colors hover:text-zinc-200",
    labels ? "min-h-11 w-full min-w-0 flex-col gap-0.5 py-1" : "size-11",
  );
}

function railClass(side: SideId, labels: boolean) {
  return cn(
    "flex shrink-0 flex-col items-center bg-chrome select-none",
    labels ? "w-14 gap-3" : "w-11",
    side === "left" ? "border-r border-zinc-800" : "border-l border-zinc-800",
  );
}

type WorkspaceAction = {
  id: string;
  label: string;
  title: string;
  icon: LucideIcon;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
};

// Fixed workspace actions share editor rail styling without registering draggable editor tools.
export function WorkspaceRail({ id, side, label, top = [], bottom = [] }: {
  id: string;
  side: SideId;
  label: string;
  top?: WorkspaceAction[];
  bottom?: WorkspaceAction[];
}) {
  const labels = useLayout(state => state.railLabels);
  function action({ id, label, title, icon: Icon, active, disabled, onClick }: WorkspaceAction) {
    return (
      <button id={id} key={id} type="button" title={title} aria-label={label} aria-pressed={active}
        disabled={disabled || !onClick} onClick={onClick}
        className={cn(
          railButtonClass(labels),
          "w-full shrink-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-400",
          "disabled:cursor-default disabled:opacity-60 disabled:hover:text-zinc-500",
          active && "rail-button-active",
        )}>
        <Icon id={id+"-icon"} size={20} strokeWidth={1.5} aria-hidden="true" />
        {labels && <RailCaption id={id+"-caption"} text={label} />}
      </button>
    );
  }
  return (
    <nav id={id} aria-label={label} aria-hidden={!top.length && !bottom.length} className={cn(railClass(side, labels), "overflow-x-hidden overflow-y-auto")}>
      {top.map(action)}
      {bottom.length > 0 && <div id={id+"-bottom"} className={cn("mt-auto mb-1 flex w-full shrink-0 flex-col", labels && "gap-3")}>
        {bottom.map(action)}
      </div>}
    </nav>
  );
}

const RAIL_UTILITY = new Set(["rail-labels"]);

const RAIL_ID: Record<SideId, string> = {
  left: "activity-rail",
  right: "activity-rail-right",
};

const BAND_ID: Record<SideId, Record<RailBand, string>> = {
  left: { top: "activity-rail-top", center: "activity-rail-center", bottom: "activity-rail-bottom" },
  right: { top: "activity-rail-right-top", center: "activity-rail-right-center", bottom: "activity-rail-right-bottom" },
};

const SPACER_ID: Record<SideId, string> = {
  left: "activity-rail-spacer",
  right: "activity-rail-right-spacer",
};

const SPACER_BOTTOM_ID: Record<SideId, string> = {
  left: "activity-rail-spacer-bottom",
  right: "activity-rail-right-spacer-bottom",
};

const PANEL_ID: Record<SideId, string> = {
  left: "side-panel-container",
  right: "side-panel-container-right",
};

function bandButtons(side: SideId, band: RailBand) {
  const root = document.getElementById(BAND_ID[side][band]);
  if (!root) return [];
  return [...root.querySelectorAll<HTMLButtonElement>("button[id^='rail-']")].filter((button) => !RAIL_UTILITY.has(button.id));
}

function indexAt(buttons: HTMLButtonElement[], y: number) {
  for (let index = 0; index < buttons.length; index += 1) {
    const button = buttons[index].getBoundingClientRect();
    if (y < button.top + button.height / 2) return index;
  }
  return buttons.length;
}

/** Above the top gap is the top band, between the gaps is the vertically centered band, and below the bottom gap is the bottom band. When center is empty, the gap splits into top / center / bottom thirds. */
function hoverOnSide(side: SideId, y: number): RailHover {
  const topSpacer = document.getElementById(SPACER_ID[side])?.getBoundingClientRect();
  const bottomSpacer = document.getElementById(SPACER_BOTTOM_ID[side])?.getBoundingClientRect();
  const top = bandButtons(side, "top");
  const center = bandButtons(side, "center");
  const bottom = bandButtons(side, "bottom");
  if (topSpacer && bottomSpacer && center.length === 0) {
    const gapTop = topSpacer.top;
    const gapBottom = bottomSpacer.bottom;
    const gapHeight = gapBottom - gapTop;
    if (y >= gapTop && y <= gapBottom) {
      if (y < gapTop + gapHeight / 3) return { side, band: "top", index: top.length };
      if (y <= gapTop + (gapHeight * 2) / 3) return { side, band: "center", index: 0 };
      return { side, band: "bottom", index: 0 };
    }
    if (y < gapTop) return { side, band: "top", index: indexAt(top, y) };
    return { side, band: "bottom", index: indexAt(bottom, y) };
  }
  if (topSpacer && bottomSpacer) {
    if (y < topSpacer.top) return { side, band: "top", index: indexAt(top, y) };
    if (y <= topSpacer.bottom) {
      const band: RailBand = y < topSpacer.top + topSpacer.height / 2 ? "top" : "center";
      return { side, band, index: band === "top" ? top.length : 0 };
    }
    if (y < bottomSpacer.top) return { side, band: "center", index: indexAt(center, y) };
    if (y <= bottomSpacer.bottom) {
      const band: RailBand = y < bottomSpacer.top + bottomSpacer.height / 2 ? "center" : "bottom";
      return { side, band, index: band === "center" ? center.length : 0 };
    }
    return { side, band: "bottom", index: indexAt(bottom, y) };
  }
  if (topSpacer && y >= topSpacer.top && y <= topSpacer.bottom) {
    if (y < topSpacer.top + topSpacer.height / 3) return { side, band: "top", index: top.length };
    if (y <= topSpacer.top + (topSpacer.height * 2) / 3) return { side, band: "center", index: 0 };
    return { side, band: "bottom", index: 0 };
  }
  if (!topSpacer || y < topSpacer.top) return { side, band: "top", index: indexAt(top, y) };
  return { side, band: "bottom", index: indexAt(bottom, y) };
}

function bottomDropIndex(hit: Element | null, x: number) {
  if (!hit?.closest("#bottom-panel, #bottom-panel-drop")) return null;
  const strip = hit.closest("#bottom-panel-tabs");
  if (!strip) return useLayout.getState().bottomTools.length;
  const tabs = strip.querySelectorAll('[role="tab"]');
  for (const [index, tab] of tabs.entries()) {
    const rect = tab.getBoundingClientRect();
    if (x < rect.left + rect.width / 2) return index;
  }
  return tabs.length;
}

function moveToBottom(tool: ToolId, index?: number) {
  useLayout.getState().moveToBottom(tool, index);
  requestAnimationFrame(() => document.getElementById("bottom-tab-" + tool)?.focus());
}

function hoverAt(x: number, y: number, element: Element | null): RailHover | null {
  // A tool button can extend beyond the nav bounds in a short window.
  const hit = element?.closest("#activity-rail, #activity-rail-right");
  if (hit) return hoverOnSide(hit.id === RAIL_ID.left ? "left" : "right", y);
  const rails: SideId[] = ["left", "right"];
  for (const side of rails) {
    const rail = document.getElementById(RAIL_ID[side]);
    if (!rail) continue;
    const rect = rail.getBoundingClientRect();
    if (x >= rect.left - 12 && x <= rect.right + 12 && y >= rect.top && y <= rect.bottom) return hoverOnSide(side, y);
  }
  for (const side of rails) {
    const panel = document.getElementById(PANEL_ID[side]);
    if (!panel) continue;
    const rect = panel.getBoundingClientRect();
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return hoverOnSide(side, y);
  }
  return null;
}

export function usePanelDrag(source: "rail" | "bottom", onMoved?: (tool: RailItem) => void) {
  const stopDrag = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);

  useEffect(() => () => stopDrag.current?.(), []);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>, tool: RailItem) => {
    if (event.button !== 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    const move = (pointer: PointerEvent) => {
      if (!moved && Math.hypot(pointer.clientX - startX, pointer.clientY - startY) < 4) return;
      if (!moved) {
        moved = true;
        document.body.classList.add("tab-dragging");
      }
      const { clientX: x, clientY: y } = pointer;
      const hit = document.elementFromPoint(x, y);
      const overSource = source === "bottom" && hit?.closest("#bottom-panel");
      const bottomIndex = source === "bottom" || tool === "bottom-panel" || isRailLauncher(tool) ? null : bottomDropIndex(hit, x);
      const editor = source === "rail" && bottomIndex === null && isEditorTool(tool) ? editorDropAt(x, y) : null;
      setRailDrag({
        tool, x, y, bottomIndex, editor,
        hover: overSource || editor || bottomIndex !== null ? null : hoverAt(x, y, hit),
      });
    };
    const up = (pointer: PointerEvent) => {
      if (moved) move(pointer);
      const current = getRailDrag();
      stop();
      if (!moved || !current) return;
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
      if (current.bottomIndex !== null && isToolId(current.tool)) {
        moveToBottom(current.tool, current.bottomIndex);
        return;
      }
      if (current.editor && isEditorTool(current.tool)) {
        dropRailTool(current.tool, current.editor);
        return;
      }
      if (current.hover) {
        const state = useLayout.getState();
        const { side, band, index } = current.hover;
        const items = railBandItems(state, side, band);
        const visible = items.filter(id => !state.railPreferences.hidden.includes(id));
        const target = index === 0 ? 0 : index < visible.length ? items.indexOf(visible[index]) : items.length;
        state.moveTool(current.tool, side, target, band);
        onMoved?.(current.tool);
      }
    };
    stopDrag.current?.();
    const stop = () => {
      stopDrag.current = null;
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("tab-dragging");
      setRailDrag(null);
    };
    stopDrag.current = stop;
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return { onPointerDown, suppressClick };
}

export function ActivityRail({ side, changedFiles, onOpenDashboard, onOpenSettings, onOpenDocs }: Props) {
  const keybindings = useSettings((state) => state.keybindings);
  const projectPath = useActiveProject()?.path ?? null;
  const remote = useConnect(selectedAgent);
  const localRunning = useRunningTaskCount(remote ? null : projectPath);
  const localTasks = useTaskCount(remote ? null : projectPath);
  const agentRunning = useAgentRuns(state => state.current?.list.filter(run => run.task && run.exit === null).length);
  const agentTasks = useAgentRuns(state => state.current?.data?.tasks.length);
  const runningTasks = remote ? agentRunning ?? 0 : localRunning;
  const taskCount = remote ? agentTasks ?? 0 : localTasks;
  const sentSkills = useSentSkillCount();
  const runningChats = useAgents(state => sessionSummary(state.states).runningCount);
  const waiting = useWaitingCount();
  const slot = useLayout(state => state[side]);
  const active = useLayout((state) => state[side].active);
  const open = useLayout((state) => state[side].open);
  const labels = useLayout((state) => state.railLabels);
  const drag = useRailDrag();
  const [menu, setMenu] = useState<{ tool?: ToolId | RailLauncher; band?: RailBand; x: number; y: number } | null>(null);
  const { onPointerDown, suppressClick } = usePanelDrag("rail");
  const settingsBinding = shortcutBinding("settings", keybindings);
  const shortcutsBinding = shortcutBinding("settings-shortcuts", keybindings);
  const modesBinding = shortcutBinding("show-modes", keybindings);
  const scmBinding = shortcutBinding("show-scm", keybindings);
  const dashboardBinding = shortcutBinding("show-dashboard", keybindings);
  const { hidden } = useLayout(state => state.railPreferences);
  const bottomInRail = useLayout(state => state.bottomInRail);
  const bottomDock = useLayout(state => state.bottomDock);
  const modesDock = useLayout(state => state.modesDock);
  const scmDock = useLayout(state => state.scmDock);
  const dashboardDock = useLayout(state => state.dashboardDock);
  const shortcutsDock = useLayout(state => state.shortcutsDock);
  const helpDock = useLayout(state => state.helpDock);
  const settingsDock = useLayout(state => state.settingsDock);
  const bottomShowing = useLayout(state => state.bottomOpen && !state.zen);
  const bottomBinding = shortcutBinding("toggle-bottom", keybindings);
  const hover = drag?.hover?.side === side ? drag.hover : null;
  const railSnapshot = { left: side === "left" ? slot : useLayout.getState().left, right: side === "right" ? slot : useLayout.getState().right, bottomInRail, bottomDock, modesDock, scmDock, dashboardDock, shortcutsDock, helpDock, settingsDock };
  const isVisible = (id: RailItem) => !hidden.includes(id) && (id !== "dashboard" || Boolean(onOpenDashboard)) && (id !== "help" || Boolean(onOpenDocs)) && (id !== "settings" || Boolean(onOpenSettings));
  const visibleTop = railBandItems(railSnapshot, side, "top").filter(isVisible);
  const visibleCenter = railBandItems(railSnapshot, side, "center").filter(isVisible);
  const visibleBottom = railBandItems(railSnapshot, side, "bottom").filter(isVisible);

  const renderTool = (tool: RailItem, index: number, band: RailBand, bandCount: number) => {
    const showBefore = hover?.band === band && hover.index === index;
    const showAfter = (band === "bottom" || band === "center") && index === bandCount - 1 && hover?.band === band && hover.index === bandCount;
    if (tool === "bottom-panel") return (
        <button
          id="rail-bottom-panel"
          key={tool}
          onPointerDown={(event) => onPointerDown(event, tool)}
          type="button"
          aria-label="Bottom panel"
          aria-pressed={bottomShowing}
          title={bottomBinding ? `Bottom panel (${keybindingLabel(bottomBinding)})` : "Bottom panel"}
          onClick={() => { if (!suppressClick.current) useLayout.getState().toggleBottom(); }}
          className={cn(railButtonClass(labels), bottomShowing && "rail-button-active", drag?.tool === tool && "opacity-40")}
        >
          {showBefore ? <DropLine id={`rail-drop-${side}-${band}-${tool}`} edge="top" /> : null}
          {showAfter ? <DropLine id={`rail-drop-${side}-bottom-end`} edge="bottom" /> : null}
          <PanelBottom id="rail-bottom-panel-icon" size={20} strokeWidth={1.5} />
          {labels ? <RailCaption id="rail-bottom-panel-caption" text="Bottom panel" /> : null}
        </button>
    );
    if (tool === "dashboard") {
      if (!onOpenDashboard) return null;
      const label = entryLabels[tool];
      const description = waiting ? `${label} · ${waiting} ${waiting === 1 ? "request" : "requests"} waiting` : label;
      return (
        <button
          id="rail-dashboard"
          key={tool}
          type="button"
          aria-label={description}
          title={dashboardBinding ? `${description} (${keybindingLabel(dashboardBinding)})` : description}
          onPointerDown={(event) => onPointerDown(event, tool)}
          onClick={() => {
            if (suppressClick.current) return;
            onOpenDashboard();
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu({ tool, band, x: event.clientX, y: event.clientY });
          }}
          className={cn(railButtonClass(labels), drag?.tool === tool && "opacity-40")}
        >
          {showBefore ? <DropLine id={`rail-drop-${side}-${band}-${tool}`} edge="top" /> : null}
          {showAfter ? <DropLine id={`rail-drop-${side}-bottom-end`} edge="bottom" /> : null}
          <span id="rail-dashboard-glyph" className="relative flex size-5 shrink-0 items-center justify-center">
            <LayoutDashboard id="rail-dashboard-icon" size={20} strokeWidth={1.5} />
            {waiting > 0 ? <RailCount id="rail-dashboard-badge" count={waiting} tone="bg-amber-600" labeled={labels} /> : null}
          </span>
          {labels ? <RailCaption id="rail-dashboard-caption" text={label} /> : null}
        </button>
      );
    }
    if (tool === "modes" || tool === "scm") {
      const label = entryLabels[tool];
      const binding = tool === "modes" ? modesBinding : scmBinding;
      const badge = tool === "scm" ? changedFiles : 0;
      return (
        <button
          id={`rail-${tool}`}
          key={tool}
          type="button"
          aria-label={badge > 0 ? `${label}, ${badge}` : label}
          title={binding ? `${label} (${keybindingLabel(binding)})` : label}
          onPointerDown={(event) => onPointerDown(event, tool)}
          onClick={() => {
            if (suppressClick.current) return;
            if (tool === "modes") useEditor.getState().openModes();
            else useEditor.getState().openChanges({ mode: "git" });
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu({ tool, band, x: event.clientX, y: event.clientY });
          }}
          className={cn(railButtonClass(labels), drag?.tool === tool && "opacity-40")}
        >
          {showBefore ? <DropLine id={`rail-drop-${side}-${band}-${tool}`} edge="top" /> : null}
          {showAfter ? <DropLine id={`rail-drop-${side}-bottom-end`} edge="bottom" /> : null}
          <span id={`rail-${tool}-glyph`} className="relative flex size-5 shrink-0 items-center justify-center">
            {tool === "modes" ? (
              <Workflow id={`rail-${tool}-icon`} size={20} strokeWidth={1.5} />
            ) : (
              <GitBranch id={`rail-${tool}-icon`} size={20} strokeWidth={1.5} />
            )}
            {badge > 0 ? <RailCount id="rail-scm-badge" count={badge} tone="bg-sky-600" labeled={labels} /> : null}
          </span>
          {labels ? <RailCaption id={`rail-${tool}-caption`} text={label} /> : null}
        </button>
      );
    }
    if (tool === "shortcuts") {
      const label = entryLabels[tool];
      return (
        <button
          id="rail-shortcuts"
          key={tool}
          type="button"
          aria-label="Keyboard shortcuts"
          title={shortcutsBinding ? `Keyboard shortcuts (${keybindingLabel(shortcutsBinding)})` : "Keyboard shortcuts"}
          onPointerDown={(event) => onPointerDown(event, tool)}
          onClick={() => {
            if (suppressClick.current) return;
            useEditor.getState().openShortcuts();
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu({ tool, band, x: event.clientX, y: event.clientY });
          }}
          className={cn(railButtonClass(labels), drag?.tool === tool && "opacity-40")}
        >
          {showBefore ? <DropLine id={`rail-drop-${side}-${band}-${tool}`} edge="top" /> : null}
          {showAfter ? <DropLine id={`rail-drop-${side}-bottom-end`} edge="bottom" /> : null}
          <span id="rail-shortcuts-glyph" className="relative flex size-5 shrink-0 items-center justify-center">
            <Keyboard id="rail-shortcuts-icon" size={20} strokeWidth={1.5} />
          </span>
          {labels ? <RailCaption id="rail-shortcuts-caption" text={label} /> : null}
        </button>
      );
    }
    if (tool === "help") {
      if (!onOpenDocs) return null;
      const label = entryLabels[tool];
      return (
        <button
          id="rail-help"
          key={tool}
          type="button"
          aria-label="Documentation"
          title="Documentation"
          onPointerDown={(event) => onPointerDown(event, tool)}
          onClick={() => {
            if (suppressClick.current) return;
            onOpenDocs();
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu({ tool, band, x: event.clientX, y: event.clientY });
          }}
          className={cn(railButtonClass(labels), drag?.tool === tool && "opacity-40")}
        >
          {showBefore ? <DropLine id={`rail-drop-${side}-${band}-${tool}`} edge="top" /> : null}
          {showAfter ? <DropLine id={`rail-drop-${side}-bottom-end`} edge="bottom" /> : null}
          <span id="rail-help-glyph" className="relative flex size-5 shrink-0 items-center justify-center">
            <CircleHelp id="rail-help-icon" size={20} strokeWidth={1.5} />
          </span>
          {labels ? <RailCaption id="rail-help-caption" text={label} /> : null}
        </button>
      );
    }
    if (tool === "settings") {
      if (!onOpenSettings) return null;
      const label = entryLabels[tool];
      return (
        <button
          id="rail-settings"
          key={tool}
          type="button"
          aria-label="Settings"
          title={settingsBinding ? `Settings (${keybindingLabel(settingsBinding)})` : "Settings"}
          onPointerDown={(event) => onPointerDown(event, tool)}
          onClick={() => {
            if (suppressClick.current) return;
            onOpenSettings();
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu({ tool, band, x: event.clientX, y: event.clientY });
          }}
          className={cn(railButtonClass(labels), drag?.tool === tool && "opacity-40")}
        >
          {showBefore ? <DropLine id={`rail-drop-${side}-${band}-${tool}`} edge="top" /> : null}
          {showAfter ? <DropLine id={`rail-drop-${side}-bottom-end`} edge="bottom" /> : null}
          <span id="rail-settings-glyph" className="relative flex size-5 shrink-0 items-center justify-center">
            <Settings id="rail-settings-icon" size={20} strokeWidth={1.5} />
          </span>
          {labels ? <RailCaption id="rail-settings-caption" text={label} /> : null}
        </button>
      );
    }
    const Icon = TOOL_ICONS[tool];
    const showing = toolIsShowing({ open, active }, tool);
    const keybindingId = BINDING_IDS[tool];
    const keybinding = keybindingId ? shortcutBinding(keybindingId, keybindings) : undefined;
    const label = TOOL_LABELS[tool];
    const title = keybinding ? `${label} (${keybindingLabel(keybinding)})` : label;
    const tasksBadge = tool === "tasks" ? (taskCount > 0 ? taskCount : runningTasks) : 0;
    const tasksTitle =
      tool !== "tasks" || tasksBadge <= 0
        ? title
        : runningTasks > 0
          ? `${title} (${runningTasks} of ${Math.max(taskCount, runningTasks)} running)`
          : `${title} (${taskCount})`;
    return (
      <button
        id={`rail-${tool}`}
        key={tool}
        type="button"
        aria-label={tasksBadge > 0 ? `${label}, ${tasksBadge}` : label}
        aria-pressed={showing}
        title={tasksTitle}
        onPointerDown={(event) => onPointerDown(event, tool)}
        onClick={() => {
          if (suppressClick.current) return;
          useLayout.getState().toggleTool(tool);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ tool, band, x: event.clientX, y: event.clientY });
        }}
        className={cn(railButtonClass(labels), showing && "rail-button-active", drag?.tool === tool && "opacity-40")}
      >
        {showBefore ? <DropLine id={`rail-drop-${side}-${band}-${tool}`} edge="top" /> : null}
        {showAfter ? <DropLine id={`rail-drop-${side}-bottom-end`} edge="bottom" /> : null}
        <span id={`rail-${tool}-glyph`} className="relative flex size-5 shrink-0 items-center justify-center">
          {tool === "sidekick" ? (
            <span id="rail-sidekick-icon" aria-hidden="true" className="size-5 bg-current"
              style={{ mask: `url("${sidekickRobot}") center / contain no-repeat` }} />
          ) : (
            <Icon id={`rail-${tool}-icon`} size={20} strokeWidth={1.5} />
          )}
          {tool === "skills" && sentSkills > 0 ? <RailCount id="rail-skills-badge" count={sentSkills} tone="bg-violet-600" labeled={labels} /> : null}
          {tool === "history" && runningChats > 0 ? <RailCount id="rail-history-badge" count={runningChats} tone="bg-violet-600" labeled={labels} /> : null}
          {tasksBadge > 0 ? <RailCount id="rail-tasks-badge" count={tasksBadge} tone={runningTasks > 0 ? "bg-lime-600" : "bg-sky-600"} labeled={labels} /> : null}
        </span>
        {labels ? <RailCaption id={`rail-${tool}-caption`} text={label} /> : null}
      </button>
    );
  };

  const selected = menu?.tool;
  function focusMenuTrigger() {
    const trigger = selected && document.getElementById(`rail-${selected}`);
    (trigger ?? document.getElementById(RAIL_ID[side]))?.focus();
  }

  return (
    <nav
      id={RAIL_ID[side]}
      tabIndex={0}
      onContextMenu={event => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        setMenu({ x: event.clientX, y: event.clientY });
      }}
      aria-label={side === "left" ? "Views" : "Secondary views"}
      className={cn(railClass(side, labels), side === "left" && "scroll-pb-10 overflow-x-hidden overflow-y-auto pb-1")}
    >
      <div id={BAND_ID[side].top} className="contents">
        {visibleTop.map((tool, index) => renderTool(tool, index, "top", visibleTop.length))}
      </div>
      <div id={SPACER_ID[side]} className="relative w-full flex-1">
        {hover?.band === "top" && hover.index === visibleTop.length ? (
          <span id={`rail-drop-zone-${side}-top`} className={cn("pointer-events-none absolute inset-x-0 top-0 bg-sky-500/10", visibleCenter.length === 0 ? "h-2/3" : "h-1/2")}>
            <DropLine id={`rail-drop-${side}-top-end`} edge="top" />
          </span>
        ) : null}
        {hover?.band === "center" && hover.index === 0 ? (
          <span id={`rail-drop-zone-${side}-center-top`} className={cn("pointer-events-none absolute inset-x-0 bottom-0 bg-sky-500/10", visibleCenter.length === 0 ? "h-1/3" : "h-1/2")}>
            {visibleCenter.length === 0 ? <DropLine id={`rail-drop-${side}-center-empty`} edge="bottom" /> : null}
          </span>
        ) : null}
      </div>
      <div id={BAND_ID[side].center} className="contents">
        {visibleCenter.map((tool, index) => renderTool(tool, index, "center", visibleCenter.length))}
      </div>
      <div id={SPACER_BOTTOM_ID[side]} className="relative w-full flex-1">
        {visibleCenter.length === 0 && hover?.band === "center" && hover.index === 0 ? (
          <span id={`rail-drop-zone-${side}-center-bottom`} className="pointer-events-none absolute inset-x-0 top-0 h-1/3 bg-sky-500/10" />
        ) : null}
        {visibleCenter.length > 0 && hover?.band === "center" && hover.index === visibleCenter.length ? (
          <span id={`rail-drop-zone-${side}-center-end`} className="pointer-events-none absolute inset-x-0 top-0 h-1/2 bg-sky-500/10" />
        ) : null}
        {hover?.band === "bottom" && hover.index === 0 ? (
          <span id={`rail-drop-zone-${side}-bottom`} className={cn("pointer-events-none absolute inset-x-0 bottom-0 bg-sky-500/10", visibleCenter.length === 0 ? "h-2/3" : "h-1/2")}>
            {visibleBottom.length === 0 ? <DropLine id={`rail-drop-${side}-bottom-start`} edge="bottom" /> : null}
          </span>
        ) : null}
      </div>
      <div id={BAND_ID[side].bottom} className="contents">
        {visibleBottom.map((tool, index) => renderTool(tool, index, "bottom", visibleBottom.length))}
      </div>

      {side === "left" && <RailLabelsSwitch id="rail-labels" labels={labels} />}
      {menu ? (
        <ContextMenu id={`rail-menu-${selected ?? side}`} label="Customize activity rails" x={menu.x} y={menu.y}
          className="max-h-[calc(100vh-16px)] w-64 max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain"
          onClose={() => {
            setMenu(null);
            focusMenuTrigger();
          }}>
          {selected && <>
            {isEditorTool(selected) && !remote && <>
            <ContextMenuItem
              id={`rail-menu-open-${selected}`}
              icon={<AppWindow />}
              label="Open as Tab"
              onClick={() => {
                const tool = selected;
                setMenu(null);
                useEditor.getState().openView(tool);
              }}
            />
            <ContextMenuSeparator id={`rail-menu-separator-${selected}`} />
            </>}
            <ContextMenuItem
              id={`rail-menu-move-${selected}`}
              icon={<ArrowLeftRight />}
              label={`Move to ${otherSide(side) === "left" ? "left" : "right"} side`}
              onClick={() => {
                const tool = selected;
                const band = menu.band;
                setMenu(null);
                useLayout.getState().moveTool(tool, otherSide(side), undefined, band);
              }}
            />
            {isToolId(selected) ? (
              <ContextMenuItem
                id={`rail-menu-bottom-${selected}`}
                icon={<PanelBottom />}
                label="Move to bottom panel"
                onClick={() => {
                  setMenu(null);
                  moveToBottom(selected);
                }}
              />
            ) : null}
          </>}
          <RailOptions />
          <ContextMenuSeparator id="rail-menu-reset-separator" />
          <ContextMenuItem
            id="rail-menu-reset"
            icon={<RotateCcw />}
            label="Reset to default"
            title="Restore tool positions on both activity rails and the bottom panel"
            onClick={() => {
              setMenu(null);
              useLayout.getState().resetRailOrder();
              requestAnimationFrame(focusMenuTrigger);
            }}
          />
        </ContextMenu>
      ) : null}
    </nav>
  );
}

const entryLabels: Record<RailEntry, string> = {
  ...TOOL_LABELS, "bottom-panel": "Bottom panel", modes: "Modes", scm: "Source Control", dashboard: "Dashboard", shortcuts: "Shortcuts", help: "Docs", settings: "Settings",
};

type RailGroup = { title: string; items: RailEntry[]; side?: SideId; band?: RailBand };

function RailOptions() {
  const state = useLayout();
  const { hidden } = state.railPreferences;
  const groups: RailGroup[] = [];
  for (const side of ["left", "right"] as const) {
    for (const band of ["top", "center", "bottom"] as const) {
      groups.push({ title: (side === "left" ? "Left" : "Right") + " / " + band, side, band, items: railBandItems(state, side, band) });
    }
  }
  const [drop, setDrop] = useState<{ group: number; index: number } | null>(null);

  function move(id: RailEntry, group: RailGroup, index: number) {
    const from = group.items.indexOf(id);
    if (from >= 0 && (index === from || index === from + 1)) return;
    if (group.side) state.moveTool(id as RailItem, group.side, index, group.band);
    else state.moveRailAction(id as RailAction, index);
    requestAnimationFrame(() => document.getElementById("rail-option-" + id)?.focus());
  }

  function target(event: ReactPointerEvent, source: RailGroup) {
    const { clientX: x, clientY: y } = event;
    const section = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-rail-group]");
    if (!section) return null;
    const group = Number(section.dataset.railGroup);
    if (!!source.side !== !!groups[group].side) return null;
    const rows = [...section.querySelectorAll("[role=menuitemcheckbox]")];
    const index = rows.findIndex(row => {
      const rect = row.getBoundingClientRect();
      return y < rect.top + rect.height / 2;
    });
    return { group, index: index < 0 ? rows.length : index };
  }

  return <>
    {groups.map((group, g) => (
      <div id={"rail-group-" + g} key={group.title} data-rail-group={g} role="group" aria-label={group.title}
        className="border-t border-zinc-700 py-1 first:border-0">
        <div id={"rail-heading-" + g} className={cn("px-3 py-1 text-xs font-medium text-zinc-400",
          drop?.group === g && !group.items.length && "bg-zinc-800 text-sky-400")}>
          {group.title}{!group.items.length && " (empty)"}
        </div>
        {group.items.map((id, i) => (
          <button id={"rail-option-" + id} key={id} type="button" role="menuitemcheckbox" tabIndex={-1}
            aria-checked={!hidden.includes(id)} title="Toggle visibility. Drag the handle or use Alt + Up/Down to move."
            className={cn("flex h-7 w-full items-center gap-2 px-3 text-left text-xs text-zinc-100 hover:bg-zinc-800 focus-visible:bg-zinc-800 focus-visible:outline-none",
              drop?.group === g && drop.index === i && "shadow-[inset_0_2px_0_var(--color-sky-500)]",
              drop?.group === g && drop.index === i + 1 && i === group.items.length - 1 && "shadow-[inset_0_-2px_0_var(--color-sky-500)]")}
            onClick={() => state.toggleRailEntry(id)}
            onKeyDown={event => {
              if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
              event.preventDefault();
              const up = event.key === "ArrowUp";
              if (up ? i > 0 : i < group.items.length - 1) move(id, group, up ? i - 1 : i + 2);
              else {
                const next = groups[g + (up ? -1 : 1)];
                if (group.side && next?.side) move(id, next, up ? next.items.length : 0);
              }
            }}>
            <Check size={14} className={cn(hidden.includes(id) && "invisible")} />
            <span id={"rail-name-" + id} className="flex-1 truncate">{entryLabels[id]}</span>
            <span id={"rail-grip-" + id} className="-mr-2 cursor-grab touch-none p-1.5 text-zinc-400 active:cursor-grabbing"
              onClick={event => event.stopPropagation()}
              onPointerDown={event => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={event => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                const menu = event.currentTarget.closest("[role=menu]");
                if (menu) {
                  const rect = menu.getBoundingClientRect();
                  if (event.clientY < rect.top + 24) menu.scrollTop -= 12;
                  if (event.clientY > rect.bottom - 24) menu.scrollTop += 12;
                }
                setDrop(target(event, group));
              }}
              onLostPointerCapture={() => setDrop(null)}
              onPointerUp={event => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                const to = target(event, group);
                setDrop(null);
                if (to) move(id, groups[to.group], to.index);
              }}>
              <GripVertical size={14} />
            </span>
          </button>
        ))}
      </div>
    ))}
  </>;
}

function DropLine({ id, edge }: { id: string; edge: "top" | "bottom" }) {
  return <span id={id} className={cn("pointer-events-none absolute inset-x-1.5 z-10 h-0.5 rounded bg-sky-400", edge === "top" ? "top-0" : "bottom-0")} />;
}

function RailCaption({ id, text }: { id: string; text: string }) {
  return (
    <span id={id} className={railCaption}>
      {text}
    </span>
  );
}

function RailCount({ id, count, tone, labeled }: { id: string; count: number; tone: string; labeled: boolean }) {
  return (
    <span
      id={id}
      className={cn(
        "absolute flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[8px] leading-none font-semibold text-white tabular-nums",
        labeled ? "-top-1.5 -right-2.5" : "-right-2 -bottom-1.5",
        tone,
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

export function RailDragGhost() {
  const drag = useRailDrag();
  if (!drag) return null;
  return (
    <div
      id="rail-drag-ghost"
      className="pointer-events-none fixed z-50 flex max-w-56 items-center rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 shadow-lg"
      style={{ left: drag.x + 10, top: drag.y + 14 }}
    >
      <span id="rail-drag-ghost-title" className="truncate">
        {entryLabels[drag.tool]}
      </span>
    </div>
  );
}
