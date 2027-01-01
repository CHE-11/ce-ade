import {
  ChevronDown,
  ChevronUp,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelRight,
  X,
} from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../../../lib/cn";
import { useFileErrors } from "../../../lib/monaco/errors";
import { observeResize } from "../../../lib/observe-resize";
import { projectKey } from "../../../lib/paths";
import { useRailBottomDropIndex, useRailToolDragging } from "../../../lib/rail-drag";
import { usePanelDrag } from "../../ActivityRail";
import { TOOL_ICONS } from "../../tool-icons";
import { useLayout, TOOL_LABELS, isToolId, type ToolId } from "../../../lib/stores/layout";
import { selectedAgent, useConnect } from "@/lib/stores/connect";
import { useAgentRuns } from "@/lib/connect/runs";
import { useTerminals } from "../../../lib/stores/terminals";
import { ContextMenu, ContextMenuItem } from "../../ContextMenu";

type Props = {
  children: React.ReactNode;
  project: string | null;
  visible: boolean;
  maximized: boolean;
  onMaximize: (value: boolean) => void;
};

const TAB_LABEL_CLASS =
  "flex h-full shrink-0 items-center gap-1.5 border-b-2 px-2 text-[11px] font-medium tracking-wide uppercase";
const TAB_ICON_CLASS = "flex h-full shrink-0 items-center justify-center gap-1 border-b-2 px-2";

/** Keep the editor's split targets available around this small drop zone. */
export function ClosedBottomPanelDropTarget() {
  const dragging = useRailToolDragging();
  const hovered = useRailBottomDropIndex() !== null;
  if (!dragging) return null;
  return (
    <div
      id="bottom-panel-drop"
      className={cn(
        "absolute bottom-2 left-1/2 z-40 flex max-w-full -translate-x-1/2 items-center gap-2 rounded border bg-chrome px-3 py-2 text-xs shadow-lg",
        hovered ? "border-sky-400 text-sky-400" : "border-zinc-700 text-zinc-300",
      )}
    >
      <PanelBottom size={14} />
      <span id="bottom-panel-drop-label" className="truncate">Move to bottom panel</span>
    </div>
  );
}

export const BottomPanel = memo(function BottomPanel({ children, project, visible, maximized, onMaximize }: Props) {
  function focusRail(tool: string) {
    onMaximize(false);
    requestAnimationFrame(() => document.getElementById("rail-" + tool)?.focus());
  }
  const { onPointerDown, suppressClick } = usePanelDrag("bottom", focusRail);
  const tools = useLayout(state => state.bottomTools);
  const dropIndex = useRailBottomDropIndex();
  const tabs = tools.map(tab => ({ tab, label: TOOL_LABELS[tab], icon: TOOL_ICONS[tab] }));
  const inRail = useLayout(state => state.bottomInRail);
  const [menu, setMenu] = useState<{ x: number; y: number; tool?: ToolId } | null>(null);
  const header = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!visible) setMenu(null);
  }, [visible]);
  function dismiss() {
    setMenu(null);
    header.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }
  function close() {
    setMenu(null);
    useLayout.getState().update({ bottomOpen: false });
    document.getElementById(inRail ? "rail-bottom-panel" : "top-bar-toggle-bottom")?.focus();
  }
  const [compact, setCompact] = useState(false);
  const tab = useLayout((state) => state.bottomTab);
  useLayoutEffect(() => {
    if (visible) header.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [visible, tab, compact]);
  const collapsed = useLayout((state) => state.bottomCollapsed);
  const files = Object.values(useFileErrors()).filter((file) => file.project === project);
  const remote = useConnect(selectedAgent);
  const count = remote ? 0 : files.reduce((sum, file) => sum + file.errors.length, 0);
  const owner = !remote && project ? projectKey(project) : null;
  const localCount = useTerminals((state) =>
    owner ? state.terminals.filter((terminal) => terminal.project === owner).length : 0,
  );
  const agentCount = useAgentRuns(state => state.current?.host === remote?.id ? state.current?.list.length : 0);
  const terminalCount = remote ? agentCount ?? 0 : localCount;
  const tabsRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const tabsEl = tabsRef.current;
    const measureEl = measureRef.current;
    if (!visible || !tabsEl || !measureEl) return;
    const syncCompact = () => {
      const available = tabsEl.getBoundingClientRect().width;
      if (available <= 0) return;
      const needed = measureEl.getBoundingClientRect().width;
      const next = Math.ceil(needed) > Math.floor(available);
      setCompact((prev) => (prev === next ? prev : next));
    };
    syncCompact();
    const stopTabs = observeResize(tabsEl, syncCompact);
    const stopMeasure = observeResize(measureEl, syncCompact);
    return () => {
      stopTabs();
      stopMeasure();
    };
  }, [visible, count, terminalCount]);

  return (
    <section id="bottom-panel" className={cn("relative min-h-0 min-w-0 flex-1 flex-col bg-chrome", visible ? "flex" : "hidden")}>
      {dropIndex !== null && (
        <div id="bottom-panel-drop-highlight" aria-hidden="true" className="pointer-events-none absolute inset-0 z-20 border border-sky-400 bg-sky-500/10" />
      )}
      <div
        id="bottom-panel-header"
        ref={header}
        onContextMenu={event => {
          event.preventDefault();
          event.stopPropagation();
          const id = (event.target as Element).closest('[role="tab"]')?.id.slice("bottom-tab-".length);
          setMenu({ tool: isToolId(id) ? id : undefined, x: event.clientX, y: event.clientY });
        }}
        className="relative flex h-8 shrink-0 select-none items-center gap-1 overflow-hidden border-b border-zinc-800/70 px-2"
      >
        <div
          id="bottom-panel-tabs"
          ref={tabsRef}
          role="tablist"
          aria-label="Bottom panel views"
          data-compact={compact ? "true" : undefined}
          className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden whitespace-nowrap"
        >
          {tabs.map((item, index) => {
            const Icon = item.icon;
            const tabTitle =
              item.tab === "errors" && count > 0
                ? `${item.label} (${count})`
                : item.tab === "terminal" && terminalCount > 0
                  ? `${item.label} (${terminalCount})`
                  : item.label;
            return (
              <button
                id={`bottom-tab-${item.tab}`}
                key={item.tab}
                type="button"
                role="tab"
                title={tabTitle}
                aria-label={tabTitle}
                aria-selected={tab === item.tab}
                onPointerDown={event => onPointerDown(event, item.tab)}
                onClick={() => {
                  if (!suppressClick.current) useLayout.getState().update({ bottomTab: item.tab, bottomCollapsed: false });
                }}
                className={cn(
                  "cursor-grab active:cursor-grabbing",
                  compact ? TAB_ICON_CLASS : TAB_LABEL_CLASS,
                  dropIndex === index && "shadow-[inset_2px_0_var(--color-sky-400)]",
                  dropIndex === tabs.length && index === tabs.length - 1 && "shadow-[inset_-2px_0_var(--color-sky-400)]",
                  tab === item.tab ? "border-sky-400 text-zinc-100" : "border-transparent text-zinc-500 hover:text-zinc-300",
                )}
              >
                {compact ? (
                  <Icon id={`bottom-tab-${item.tab}-icon`} size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
                ) : (
                  item.label
                )}
                {item.tab === "errors" && count > 0 && (
                  <span id="bottom-tab-error-count" className="rounded-full bg-red-500/20 px-1.5 text-[10px] text-red-400">
                    {count}
                  </span>
                )}
                {item.tab === "terminal" && terminalCount > 0 && (
                  <span id="bottom-tab-terminal-count" className="rounded-full bg-zinc-800 px-1.5 text-[10px] tabular-nums text-zinc-300">
                    {terminalCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div id="bottom-panel-actions" className="flex shrink-0 items-center gap-1">
          {maximized || !inRail ? <button
            id="bottom-panel-collapse"
            type="button"
            title={maximized ? "Restore panel" : collapsed ? "Expand panel" : "Collapse panel"}
            aria-label={maximized ? "Restore panel" : collapsed ? "Expand panel" : "Collapse panel"}
            aria-expanded={!collapsed}
            aria-controls="bottom-panel-body"
            onClick={() => maximized ? onMaximize(false) : useLayout.getState().toggleBottomCollapsed()}
            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            {maximized ? <Minimize2 size={14} /> : collapsed ? <ChevronUp id="bottom-panel-collapse-icon" size={14} /> : <ChevronDown id="bottom-panel-collapse-icon" size={14} />}
          </button> : null}
          <button
            id="bottom-panel-close"
            type="button"
            title="Hide panel (Ctrl+J)"
            aria-label="Hide panel"
            onClick={close}
            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X id="bottom-panel-close-icon" size={14} />
          </button>
        </div>
        <div
          id="bottom-panel-measure"
          ref={measureRef}
          aria-hidden="true"
          className="pointer-events-none invisible absolute top-0 left-0 flex h-full w-max items-center gap-1 whitespace-nowrap"
        >
          {tabs.map((item) => (
            <span id={`bottom-tab-measure-${item.tab}`} key={item.tab} className={cn(TAB_LABEL_CLASS, "border-transparent")}>
              {item.label}
              {item.tab === "errors" && count > 0 ? (
                <span id="bottom-tab-measure-error-count" className="rounded-full bg-red-500/20 px-1.5 text-[10px] text-red-400">
                  {count}
                </span>
              ) : null}
              {item.tab === "terminal" && terminalCount > 0 ? (
                <span id="bottom-tab-measure-terminal-count" className="rounded-full bg-zinc-800 px-1.5 text-[10px] tabular-nums text-zinc-300">
                  {terminalCount}
                </span>
              ) : null}
            </span>
          ))}
        </div>
      </div>
      {menu && visible ? (
        <ContextMenu id="bottom-panel-menu" label="Bottom panel" {...menu} onClose={dismiss}>
          {menu.tool && (["left", "right"] as const).map(side => (
            <ContextMenuItem
              id={"bottom-panel-menu-" + side}
              key={side}
              label={`Move to ${side} side`}
              onClick={() => {
                if (!menu.tool) return;
                setMenu(null);
                useLayout.getState().moveTool(menu.tool, side);
                focusRail(menu.tool);
              }}
            />
          ))}
          <ContextMenuItem
            id="bottom-panel-menu-move"
            icon={inRail ? <PanelBottom /> : <PanelRight />}
            label={inRail ? "Move to bottom" : "Move entire panel to activity rail"}
            onClick={() => {
              dismiss();
              onMaximize(false);
              useLayout.getState().update({ bottomInRail: !inRail, bottomCollapsed: false });
            }}
          />
          <ContextMenuItem
            id="bottom-panel-menu-expand"
            icon={maximized ? <Minimize2 /> : <Maximize2 />}
            label={maximized ? "Restore" : "Expand"}
            onClick={() => {
              dismiss();
              if (collapsed) useLayout.getState().toggleBottomCollapsed();
              else onMaximize(!maximized);
            }}
          />
          <ContextMenuItem id="bottom-panel-menu-close" icon={<X />} label="Close" onClick={close} />
        </ContextMenu>
      ) : null}
      <div id="bottom-panel-body" className={cn("min-h-0 flex-1 flex-col", collapsed ? "hidden" : "flex")}>
        {!tools.length && <p id="bottom-panel-empty" className="m-auto px-4 text-center text-xs text-zinc-400">Drag an activity rail icon here or right-click it and choose “Move to bottom panel”.</p>}
        {children}
      </div>
    </section>
  );
});
