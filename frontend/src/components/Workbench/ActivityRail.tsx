import { AppWindow, ArrowLeftRight, CircleHelp, Keyboard, Settings } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { cn } from "../../lib/cn";
import { keybindingLabel } from "../../lib/commands";
import { dropRailTool, editorDropAt, getRailDrag, setRailDrag, useRailDrag, type RailHover } from "../../lib/rail-drag";
import { shortcutBinding } from "../../lib/shortcuts";
import { useAgents } from "../../lib/stores/agents";
import { useEditor } from "../../lib/stores/editor";
import { otherSide, TOOL_LABELS, toolIsShowing, useLayout, type SideId, type ToolId } from "../../lib/stores/layout";
import { useActiveProject } from "../../lib/stores/projects";
import { useSettings } from "../../lib/stores/settings";
import { useSentSkillCount } from "../../lib/stores/skills";
import { useRunningTaskCount, useTaskCount } from "../../lib/stores/tasks";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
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
  history: "show-history",
  chatstats: "show-chat-stats",
  acpx: "show-acpx-test",
};

const railButton = "relative flex size-11 cursor-pointer items-center justify-center text-zinc-500 transition-colors hover:text-zinc-200";

const RAIL_ID: Record<SideId, string> = {
  left: "activity-rail",
  right: "activity-rail-right",
};

function hoverAt(x: number, y: number): RailHover | null {
  const rails: SideId[] = ["left", "right"];
  for (const side of rails) {
    const rail = document.getElementById(RAIL_ID[side]);
    if (!rail) continue;
    const rect = rail.getBoundingClientRect();
    if (x < rect.left - 12 || x > rect.right + 12 || y < rect.top || y > rect.bottom) continue;
    const buttons = [...rail.querySelectorAll<HTMLButtonElement>("button[id^='rail-']")].filter(
      (button) => button.id !== "rail-settings" && button.id !== "rail-help" && button.id !== "rail-shortcuts",
    );
    for (let index = 0; index < buttons.length; index += 1) {
      const button = buttons[index].getBoundingClientRect();
      if (y < button.top + button.height / 2) return { side, index };
    }
    return { side, index: buttons.length };
  }
  return null;
}

export function ActivityRail({ side, changedFiles, onOpenSettings, onOpenDocs }: Props) {
  const keybindings = useSettings((state) => state.keybindings);
  const projectPath = useActiveProject()?.path ?? null;
  const runningTasks = useRunningTaskCount(projectPath);
  const taskCount = useTaskCount(projectPath);
  const sentSkills = useSentSkillCount();
  const runningChats = useAgents((state) => {
    let count = 0;
    for (const item of Object.values(state.states)) {
      if (item.running) count += 1;
    }
    return count;
  });
  const order = useLayout((state) => state[side].order);
  const active = useLayout((state) => state[side].active);
  const open = useLayout((state) => state[side].open);
  const shortcutsOpen = useLayout((state) => state.shortcutsOpen);
  const drag = useRailDrag();
  const [menu, setMenu] = useState<{ tool: ToolId; x: number; y: number } | null>(null);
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
      if (current.hover) useLayout.getState().moveTool(current.tool, current.hover.side, current.hover.index);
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
  const shortcutsShowing = side === "left" && shortcutsOpen && open;
  const hover = drag?.hover?.side === side ? drag.hover : null;
  const emptyTarget = drag !== null && order.length === 0 && hover !== null;

  return (
    <nav
      id={RAIL_ID[side]}
      aria-label={side === "left" ? "Views" : "Secondary views"}
      className={cn(
        "flex w-11 shrink-0 flex-col items-center bg-zinc-950 select-none",
        side === "left" ? "border-r border-zinc-800" : "border-l border-zinc-800",
        emptyTarget && "bg-sky-500/10",
      )}
    >
      {order.map((tool, index) => {
        const Icon = TOOL_ICONS[tool];
        const showing = toolIsShowing({ open, active }, tool) && !shortcutsShowing;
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
              setMenu({ tool, x: event.clientX, y: event.clientY });
            }}
            className={cn(railButton, showing && "rail-button-active", drag?.tool === tool && "opacity-40")}
          >
            {hover?.index === index ? <span id={`rail-drop-${side}-${tool}`} className="pointer-events-none absolute inset-x-1.5 top-0 z-10 h-0.5 rounded bg-sky-400" /> : null}
            <Icon id={`rail-${tool}-icon`} size={20} strokeWidth={1.5} />
            {tool === "scm" && changedFiles > 0 ? (
              <span
                id="rail-scm-badge"
                className="absolute right-1 bottom-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-sky-600 px-1 text-[9px] leading-none font-semibold text-white tabular-nums"
              >
                {changedFiles > 99 ? "99+" : changedFiles}
              </span>
            ) : null}
            {tool === "skills" && sentSkills > 0 ? (
              <span
                id="rail-skills-badge"
                className="absolute right-1 bottom-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-violet-600 px-1 text-[9px] leading-none font-semibold text-white tabular-nums"
              >
                {sentSkills > 99 ? "99+" : sentSkills}
              </span>
            ) : null}
            {tool === "history" && runningChats > 0 ? (
              <span
                id="rail-history-badge"
                className="absolute right-1 bottom-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-violet-600 px-1 text-[9px] leading-none font-semibold text-white tabular-nums"
              >
                {runningChats > 99 ? "99+" : runningChats}
              </span>
            ) : null}
            {tasksBadge > 0 ? (
              <span
                id="rail-tasks-badge"
                className={cn(
                  "absolute right-1 bottom-1.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] leading-none font-semibold text-white tabular-nums",
                  runningTasks > 0 ? "bg-lime-600" : "bg-sky-600",
                )}
              >
                {tasksBadge > 99 ? "99+" : tasksBadge}
              </span>
            ) : null}
          </button>
        );
      })}
      <div id={side === "left" ? "activity-rail-spacer" : "activity-rail-right-spacer"} className="relative w-full flex-1">
        {hover?.index === order.length ? <span id={`rail-drop-${side}-end`} className="pointer-events-none absolute inset-x-1.5 top-0 z-10 h-0.5 rounded bg-sky-400" /> : null}
      </div>
      {side === "left" ? (
        <button
          id="rail-shortcuts"
          type="button"
          aria-label="Keyboard shortcuts"
          aria-pressed={shortcutsShowing}
          title={shortcutsBinding ? `Keyboard shortcuts (${keybindingLabel(shortcutsBinding)})` : "Keyboard shortcuts"}
          onClick={() => useLayout.getState().toggleShortcuts()}
          className={cn(railButton, "cursor-pointer", shortcutsShowing && "rail-button-active")}
        >
          <Keyboard id="rail-shortcuts-icon" size={20} strokeWidth={1.5} />
        </button>
      ) : null}
      {side === "left" && onOpenDocs ? (
        <button id="rail-help" type="button" aria-label="Documentation" title="Documentation" onClick={onOpenDocs} className={cn(railButton, "cursor-pointer")}>
          <CircleHelp id="rail-help-icon" size={20} strokeWidth={1.5} />
        </button>
      ) : null}
      {side === "left" && onOpenSettings ? (
        <button
          id="rail-settings"
          type="button"
          aria-label="Settings"
          title={settingsBinding ? `Settings (${keybindingLabel(settingsBinding)})` : "Settings"}
          onClick={onOpenSettings}
          className={cn(railButton, "mb-1 cursor-pointer")}
        >
          <Settings id="rail-settings-icon" size={20} strokeWidth={1.5} />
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
              setMenu(null);
              useLayout.getState().moveTool(tool, otherSide(side));
            }}
          />
        </ContextMenu>
      ) : null}
    </nav>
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
