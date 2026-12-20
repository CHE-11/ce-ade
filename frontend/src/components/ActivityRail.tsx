import { sessionSummary } from "../lib/agent/session-summary";
import { AppWindow, ArrowLeftRight, Baseline, CircleHelp, Keyboard, PanelBottom, Settings, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { cn } from "../lib/cn";
import { keybindingLabel } from "../lib/commands";
import { dropRailTool, editorDropAt, getRailDrag, setRailDrag, useRailDrag, type RailHover } from "../lib/rail-drag";
import { shortcutBinding } from "../lib/shortcuts";
import { useAgents } from "../lib/stores/agents";
import { useAiChat } from "../lib/stores/ai-chat";
import { useEditor } from "../lib/stores/editor";
import { otherSide, TOOL_LABELS, toolIsShowing, useLayout, type RailBand, type SideId, type ToolId } from "../lib/stores/layout";
import { useActiveProject } from "../lib/stores/projects";
import { useSettings } from "../lib/stores/settings";
import { useSentSkillCount } from "../lib/stores/skills";
import { useRunningTaskCount, useTaskCount } from "../lib/stores/tasks";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "./ContextMenu";
import { TOOL_ICONS } from "./tool-icons";

type Props = {
  side: SideId;
  changedFiles: number;
  onOpenSettings?: () => void;
  onOpenDocs?: () => void;
};

const BINDING_IDS: Partial<Record<ToolId, string>> = {
  explorer: "show-explorer",
  search: "search-files",
  scm: "show-scm",
  plugins: "show-plugins",
  aichat: "show-ai-chat",
  history: "show-history",
  chatstats: "show-chat-stats",
  commands: "show-commands",
  acpx: "show-acpx-test",
  usage: "show-usage",
  companion: "show-companion",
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

const RAIL_UTILITY = new Set(["rail-settings", "rail-help", "rail-shortcuts", "rail-labels", "rail-bottom-panel"]);

const RAIL_ID: Record<SideId, string> = {
  left: "activity-rail",
  right: "activity-rail-right",
};

const BAND_ID: Record<SideId, Record<RailBand, string>> = {
  left: { top: "activity-rail-top", bottom: "activity-rail-bottom" },
  right: { top: "activity-rail-right-top", bottom: "activity-rail-right-bottom" },
};

const SPACER_ID: Record<SideId, string> = {
  left: "activity-rail-spacer",
  right: "activity-rail-right-spacer",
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

/** Above the gap, or in its upper half, is the top band. The lower half, the bottom icons, and the utility buttons are the bottom band. */
function hoverOnSide(side: SideId, y: number): RailHover {
  const spacer = document.getElementById(SPACER_ID[side])?.getBoundingClientRect();
  const top = bandButtons(side, "top");
  const bottom = bandButtons(side, "bottom");
  if (spacer && y >= spacer.top && y <= spacer.bottom) {
    const band: RailBand = y < spacer.top + spacer.height / 2 ? "top" : "bottom";
    return { side, band, index: band === "top" ? top.length : 0 };
  }
  if (!spacer || y < spacer.top) return { side, band: "top", index: indexAt(top, y) };
  return { side, band: "bottom", index: indexAt(bottom, y) };
}

function hoverAt(x: number, y: number): RailHover | null {
  // A tool button can extend beyond the nav bounds in a short window.
  const hit = document.elementFromPoint(x, y)?.closest("#activity-rail, #activity-rail-right");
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

export function ActivityRail({ side, changedFiles, onOpenSettings, onOpenDocs }: Props) {
  const keybindings = useSettings((state) => state.keybindings);
  const projectPath = useActiveProject()?.path ?? null;
  const runningTasks = useRunningTaskCount(projectPath);
  const taskCount = useTaskCount(projectPath);
  const sentSkills = useSentSkillCount();
  const aiChatRunning = useAiChat((state) => (state.turnId ? 1 : 0));
  const aiChatUnread = useAiChat((state) => state.history.filter((item) => item.unread).length);
  const runningChats = useAgents(state => sessionSummary(state.states).runningCount);
  const order = useLayout((state) => state[side].order);
  const topCount = useLayout((state) => state[side].topCount);
  const active = useLayout((state) => state[side].active);
  const open = useLayout((state) => state[side].open);
  const labels = useLayout((state) => state.railLabels);
  const drag = useRailDrag();
  const [menu, setMenu] = useState<{ tool: ToolId; band: RailBand; x: number; y: number } | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);

  useEffect(() => () => stopDrag.current?.(), []);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>, tool: ToolId) => {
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
      const editor = editorDropAt(pointer.clientX, pointer.clientY);
      setRailDrag({
        tool,
        x: pointer.clientX,
        y: pointer.clientY,
        hover: editor ? null : hoverAt(pointer.clientX, pointer.clientY),
        editor,
      });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      stopDrag.current = null;
      document.body.classList.remove("tab-dragging");
      const current = getRailDrag();
      setRailDrag(null);
      if (!moved || !current) return;
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
      if (current.editor) {
        dropRailTool(current.tool, current.editor);
        return;
      }
      if (current.hover) useLayout.getState().moveTool(current.tool, current.hover.side, current.hover.index, current.hover.band);
    };
    stopDrag.current?.();
    stopDrag.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("tab-dragging");
      setRailDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const settingsBinding = shortcutBinding("settings", keybindings);
  const shortcutsBinding = shortcutBinding("settings-shortcuts", keybindings);
  const utility = useEditor((state) => side === "right" ? state.utility?.kind : undefined);
  const shortcutsShowing = utility === "shortcuts";
  const bottomInRail = useLayout(state => side === "right" && state.bottomInRail);
  const bottomShowing = useLayout(state => state.bottomOpen && !state.zen) && !utility;
  const bottomBinding = shortcutBinding("toggle-bottom", keybindings);
  const hover = drag?.hover?.side === side ? drag.hover : null;
  const count = Math.max(0, Math.min(order.length, Number.isFinite(topCount) ? topCount : order.length));
  const top = order.slice(0, count);
  const bottom = order.slice(count);

  const renderTool = (tool: ToolId, index: number, band: RailBand, bandCount: number) => {
    const Icon = TOOL_ICONS[tool];
    const showing = !utility && toolIsShowing({ open, active }, tool);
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
    const showBefore = hover?.band === band && hover.index === index;
    const showAfter = band === "bottom" && index === bandCount - 1 && hover?.band === "bottom" && hover.index === bandCount;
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
          if (utility) {
            useEditor.getState().closeUtility();
            if (toolIsShowing({ open, active }, tool)) return;
          }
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
          <Icon id={`rail-${tool}-icon`} size={20} strokeWidth={1.5} />
          {tool === "scm" && changedFiles > 0 ? <RailCount id="rail-scm-badge" count={changedFiles} tone="bg-sky-600" labeled={labels} /> : null}
          {tool === "skills" && sentSkills > 0 ? <RailCount id="rail-skills-badge" count={sentSkills} tone="bg-violet-600" labeled={labels} /> : null}
          {tool === "aichat" && aiChatRunning > 0 ? <RailCount id="rail-aichat-badge" count={aiChatRunning} tone="bg-sky-600" labeled={labels} /> : null}
          {tool === "aichat" && aiChatRunning === 0 && aiChatUnread > 0 ? <RailCount id="rail-aichat-unread" count={aiChatUnread} tone="bg-amber-600" labeled={labels} /> : null}
          {tool === "history" && runningChats > 0 ? <RailCount id="rail-history-badge" count={runningChats} tone="bg-violet-600" labeled={labels} /> : null}
          {tasksBadge > 0 ? <RailCount id="rail-tasks-badge" count={tasksBadge} tone={runningTasks > 0 ? "bg-lime-600" : "bg-sky-600"} labeled={labels} /> : null}
        </span>
        {labels ? <RailCaption id={`rail-${tool}-caption`} text={label} /> : null}
      </button>
    );
  };

  return (
    <nav
      id={RAIL_ID[side]}
      aria-label={side === "left" ? "Views" : "Secondary views"}
      className={railClass(side, labels)}
    >
      <div id={BAND_ID[side].top} className="contents">
        {top.map((tool, index) => renderTool(tool, index, "top", top.length))}
      </div>
      <div id={SPACER_ID[side]} className="relative w-full flex-1">
        {hover?.band === "top" && hover.index === top.length ? (
          <span id={`rail-drop-zone-${side}-top`} className="pointer-events-none absolute inset-x-0 top-0 h-1/2 bg-sky-500/10">
            <DropLine id={`rail-drop-${side}-top-end`} edge="top" />
          </span>
        ) : null}
        {hover?.band === "bottom" && hover.index === 0 ? (
          <span id={`rail-drop-zone-${side}-bottom`} className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-sky-500/10">
            {bottom.length === 0 ? <DropLine id={`rail-drop-${side}-bottom-start`} edge="bottom" /> : null}
          </span>
        ) : null}
      </div>
      <div id={BAND_ID[side].bottom} className="contents">
        {bottom.map((tool, index) => renderTool(tool, index, "bottom", bottom.length))}
      </div>
      {bottomInRail ? (
        <button
          id="rail-bottom-panel"
          type="button"
          aria-label="Bottom panel"
          aria-pressed={bottomShowing}
          title={bottomBinding ? `Bottom panel (${keybindingLabel(bottomBinding)})` : "Bottom panel"}
          onClick={() => {
            if (utility) useEditor.getState().closeUtility();
            if (!utility || !useLayout.getState().bottomOpen) useLayout.getState().toggleBottom();
          }}
          className={cn(railButtonClass(labels), bottomShowing && "rail-button-active")}
        >
          <PanelBottom id="rail-bottom-panel-icon" size={20} strokeWidth={1.5} />
          {labels ? <RailCaption id="rail-bottom-panel-caption" text="Bottom panel" /> : null}
        </button>
      ) : null}
      {side === "right" ? (
        <button
          id="rail-labels"
          type="button"
          aria-label={labels ? "Hide labels" : "Show labels"}
          aria-pressed={labels}
          title={labels ? "Hide labels" : "Show labels"}
          onClick={() => useLayout.getState().toggleRailLabels()}
          className={cn(railButtonClass(labels), labels && "rail-button-active")}
        >
          <span id="rail-labels-glyph" className="relative flex size-5 shrink-0 items-center justify-center">
            <Baseline id="rail-labels-icon" size={20} strokeWidth={1.5} />
          </span>
          {labels ? <RailCaption id="rail-labels-caption" text="Labels" /> : null}
        </button>
      ) : null}
      {side === "right" ? (
        <button
          id="rail-shortcuts"
          type="button"
          aria-label="Keyboard shortcuts"
          aria-pressed={shortcutsShowing}
          title={shortcutsBinding ? `Keyboard shortcuts (${keybindingLabel(shortcutsBinding)})` : "Keyboard shortcuts"}
          onClick={() => useEditor.getState().toggleShortcuts()}
          className={cn(railButtonClass(labels), shortcutsShowing && "rail-button-active")}
        >
          <span id="rail-shortcuts-glyph" className="relative flex size-5 shrink-0 items-center justify-center">
            <Keyboard id="rail-shortcuts-icon" size={20} strokeWidth={1.5} />
          </span>
          {labels ? <RailCaption id="rail-shortcuts-caption" text="Shortcuts" /> : null}
        </button>
      ) : null}
      {side === "right" && onOpenDocs ? (
        <button id="rail-help" type="button" aria-label="Documentation" title="Documentation" aria-pressed={utility === "docs"} onClick={utility === "docs" ? useEditor.getState().closeUtility : onOpenDocs} className={cn(railButtonClass(labels), utility === "docs" && "rail-button-active")}>
          <span id="rail-help-glyph" className="relative flex size-5 shrink-0 items-center justify-center">
            <CircleHelp id="rail-help-icon" size={20} strokeWidth={1.5} />
          </span>
          {labels ? <RailCaption id="rail-help-caption" text="Docs" /> : null}
        </button>
      ) : null}
      {side === "right" && onOpenSettings ? (
        <button
          id="rail-settings"
          type="button"
          aria-label="Settings"
          title={settingsBinding ? `Settings (${keybindingLabel(settingsBinding)})` : "Settings"}
          aria-pressed={utility === "settings"}
          onClick={utility === "settings" ? useEditor.getState().closeUtility : onOpenSettings}
          className={cn(railButtonClass(labels), "mb-1", utility === "settings" && "rail-button-active")}
        >
          <span id="rail-settings-glyph" className="relative flex size-5 shrink-0 items-center justify-center">
            <Settings id="rail-settings-icon" size={20} strokeWidth={1.5} />
          </span>
          {labels ? <RailCaption id="rail-settings-caption" text="Settings" /> : null}
        </button>
      ) : null}
      {menu ? (
        <ContextMenu id={`rail-menu-${menu.tool}`} label={TOOL_LABELS[menu.tool]} x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <ContextMenuItem
            id={`rail-menu-open-${menu.tool}`}
            icon={<AppWindow />}
            label="Open as Tab"
            onClick={() => {
              const tool = menu.tool;
              setMenu(null);
              useEditor.getState().openView(tool);
            }}
          />
          <ContextMenuSeparator id={`rail-menu-separator-${menu.tool}`} />
          <ContextMenuItem
            id={`rail-menu-move-${menu.tool}`}
            icon={<ArrowLeftRight />}
            label={`Move to ${otherSide(side) === "left" ? "left" : "right"} side`}
            onClick={() => {
              const tool = menu.tool;
              const band = menu.band;
              setMenu(null);
              useLayout.getState().moveTool(tool, otherSide(side), undefined, band);
            }}
          />
        </ContextMenu>
      ) : null}
    </nav>
  );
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
        {TOOL_LABELS[drag.tool]}
      </span>
    </div>
  );
}
