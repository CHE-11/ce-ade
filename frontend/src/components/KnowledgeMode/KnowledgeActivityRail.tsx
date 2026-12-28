import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowLeftRight,
  ArrowUpDown,
  ArrowUpRight,
  Check,
  Files,
  Ghost,
  Hash,
  Link2,
  Link2Off,
  ListTree,
  MessageSquare,
  Network,
  RotateCcw,
  Search,
  Settings,
  SlidersHorizontal,
  Table2,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/cn";
import {
  isKnowledgePanelView,
  knowledgeRailBands,
  otherKnowledgeSide,
  type KnowledgePanelView,
  type KnowledgeRailBand,
  type KnowledgeRailEntry,
  type KnowledgeRailItem,
  type KnowledgeRailSide,
  type KnowledgeRailState,
} from "@/lib/knowledge-vault";
import { useLayout } from "@/lib/stores/layout";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { RailLabelsSwitch } from "../RailLabelsSwitch";

export const KNOWLEDGE_PANEL_TITLES: Record<KnowledgePanelView, string> = {
  files: "Files",
  search: "Search",
  tags: "Tags",
  dataview: "Dataview",
  broken: "Broken links",
  orphans: "Orphans",
  trash: "Trash",
  recovery: "Recovery",
  chat: "Agent",
  backlinks: "Backlinks",
  outline: "Outline",
  outgoing: "Outgoing",
  properties: "Properties",
};

type RailItemMeta = {
  buttonId: string;
  iconId: string;
  captionId: string;
  label: string;
  icon: LucideIcon;
};

export const KNOWLEDGE_RAIL_META: Record<KnowledgeRailItem, RailItemMeta> = {
  files: { buttonId: "knowledge-toggle-files", iconId: "knowledge-files-icon", captionId: "knowledge-toggle-files-caption", label: "Files", icon: Files },
  search: { buttonId: "knowledge-toggle-search", iconId: "knowledge-search-icon", captionId: "knowledge-toggle-search-caption", label: "Search", icon: Search },
  tags: { buttonId: "knowledge-toggle-tags", iconId: "knowledge-tags-icon", captionId: "knowledge-toggle-tags-caption", label: "Tags", icon: Hash },
  graph: { buttonId: "knowledge-toggle-graph", iconId: "knowledge-graph-icon", captionId: "knowledge-toggle-graph-caption", label: "Graph", icon: Network },
  dataview: { buttonId: "knowledge-toggle-dataview", iconId: "knowledge-dataview-icon", captionId: "knowledge-toggle-dataview-caption", label: "Dataview", icon: Table2 },
  broken: { buttonId: "knowledge-toggle-broken", iconId: "knowledge-broken-icon", captionId: "knowledge-toggle-broken-caption", label: "Broken links", icon: Link2Off },
  orphans: { buttonId: "knowledge-toggle-orphans", iconId: "knowledge-orphans-icon", captionId: "knowledge-toggle-orphans-caption", label: "Orphans", icon: Ghost },
  trash: { buttonId: "knowledge-toggle-trash", iconId: "knowledge-trash-icon", captionId: "knowledge-toggle-trash-caption", label: "Trash", icon: Trash2 },
  recovery: { buttonId: "knowledge-toggle-recovery", iconId: "knowledge-recovery-icon", captionId: "knowledge-toggle-recovery-caption", label: "Recovery", icon: RotateCcw },
  chat: { buttonId: "knowledge-toggle-chat", iconId: "knowledge-chat-icon", captionId: "knowledge-chat-caption", label: "Agent", icon: MessageSquare },
  backlinks: { buttonId: "knowledge-right-backlinks", iconId: "knowledge-right-backlinks-icon", captionId: "knowledge-right-backlinks-label", label: "Backlinks", icon: Link2 },
  outline: { buttonId: "knowledge-right-outline", iconId: "knowledge-right-outline-icon", captionId: "knowledge-right-outline-label", label: "Outline", icon: ListTree },
  outgoing: { buttonId: "knowledge-right-outgoing", iconId: "knowledge-right-outgoing-icon", captionId: "knowledge-right-outgoing-label", label: "Outgoing", icon: ArrowUpRight },
  properties: { buttonId: "knowledge-right-properties", iconId: "knowledge-right-properties-icon", captionId: "knowledge-right-properties-label", label: "Properties", icon: SlidersHorizontal },
};

type KnowledgeRailHover = {
  side: KnowledgeRailSide;
  band: KnowledgeRailBand;
  index: number;
};

type KnowledgeRailDrag = {
  item: KnowledgeRailItem;
  x: number;
  y: number;
  hover: KnowledgeRailHover | null;
};

let currentDrag: KnowledgeRailDrag | null = null;
const dragListeners = new Set<() => void>();

function emitDrag() {
  for (const listener of dragListeners) listener();
}

function sameDrag(left: KnowledgeRailDrag | null, right: KnowledgeRailDrag | null) {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.item === right.item &&
    left.x === right.x &&
    left.y === right.y &&
    left.hover?.side === right.hover?.side &&
    left.hover?.band === right.hover?.band &&
    left.hover?.index === right.hover?.index
  );
}

function setKnowledgeRailDrag(next: KnowledgeRailDrag | null) {
  if (sameDrag(currentDrag, next)) return;
  currentDrag = next;
  emitDrag();
}

function subscribeDrag(listener: () => void) {
  dragListeners.add(listener);
  return () => dragListeners.delete(listener);
}

function useKnowledgeRailDrag() {
  return useSyncExternalStore(subscribeDrag, () => currentDrag);
}

const RAIL_ID: Record<KnowledgeRailSide, string> = {
  left: "knowledge-left-rail",
  right: "knowledge-right-rail",
};

const BAND_ID: Record<KnowledgeRailSide, Record<KnowledgeRailBand, string>> = {
  left: { top: "knowledge-left-rail-top", bottom: "knowledge-left-rail-bottom" },
  right: { top: "knowledge-right-rail-top", bottom: "knowledge-right-rail-bottom" },
};

const SPACER_ID: Record<KnowledgeRailSide, string> = {
  left: "knowledge-left-rail-spacer",
  right: "knowledge-right-rail-spacer",
};

const PANEL_ID: Record<KnowledgeRailSide, string> = {
  left: "knowledge-explorer",
  right: "knowledge-right-panel",
};

function bandButtons(side: KnowledgeRailSide, band: KnowledgeRailBand) {
  const root = document.getElementById(BAND_ID[side][band]);
  if (!root) return [];
  return [...root.querySelectorAll<HTMLButtonElement>("button[data-knowledge-rail-item]")];
}

function indexAt(buttons: HTMLButtonElement[], y: number) {
  for (let index = 0; index < buttons.length; index += 1) {
    const rect = buttons[index].getBoundingClientRect();
    if (y < rect.top + rect.height / 2) return index;
  }
  return buttons.length;
}

function hoverOnSide(side: KnowledgeRailSide, y: number): KnowledgeRailHover {
  const spacer = document.getElementById(SPACER_ID[side])?.getBoundingClientRect();
  const top = bandButtons(side, "top");
  const bottom = bandButtons(side, "bottom");
  if (spacer && y >= spacer.top && y <= spacer.bottom) {
    const band: KnowledgeRailBand = y < spacer.top + spacer.height / 2 ? "top" : "bottom";
    return { side, band, index: band === "top" ? top.length : 0 };
  }
  if (!spacer || y < spacer.top) return { side, band: "top", index: indexAt(top, y) };
  return { side, band: "bottom", index: indexAt(bottom, y) };
}

function hoverAt(x: number, y: number, element: Element | null): KnowledgeRailHover | null {
  const hit = element?.closest("#knowledge-left-rail, #knowledge-right-rail");
  if (hit) return hoverOnSide(hit.id === RAIL_ID.left ? "left" : "right", y);
  const sides: KnowledgeRailSide[] = ["left", "right"];
  for (const side of sides) {
    const rail = document.getElementById(RAIL_ID[side]);
    if (!rail) continue;
    const rect = rail.getBoundingClientRect();
    if (x >= rect.left - 12 && x <= rect.right + 12 && y >= rect.top && y <= rect.bottom) return hoverOnSide(side, y);
  }
  for (const side of sides) {
    const panel = document.getElementById(PANEL_ID[side]);
    if (!panel) continue;
    const rect = panel.getBoundingClientRect();
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return hoverOnSide(side, y);
  }
  return null;
}

const railCaption = "line-clamp-2 w-full min-w-0 px-1 py-0.5 text-center text-[8px] leading-[1.15] [overflow-wrap:anywhere]";

function railButtonClass(labels: boolean, side: KnowledgeRailSide, active = false) {
  return cn(
    "relative flex shrink-0 cursor-pointer items-center justify-center text-zinc-400 transition-colors hover:text-zinc-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-400",
    labels ? "min-h-11 w-full min-w-0 flex-col gap-0.5 py-1" : "size-11",
    active && (side === "left" ? "rail-button-active" : "text-zinc-100 shadow-[inset_-2px_0_0_var(--app-sky-400)]"),
  );
}

function DropLine({ id, edge }: { id: string; edge: "top" | "bottom" }) {
  return (
    <span
      id={id}
      className={cn(
        "pointer-events-none absolute inset-x-1.5 z-10 h-0.5 rounded bg-sky-400",
        edge === "top" ? "top-0" : "bottom-0",
      )}
    />
  );
}

type Props = {
  side: KnowledgeRailSide;
  rails: KnowledgeRailState;
  onToggleIcon: (item: KnowledgeRailEntry) => void;
  visible: boolean;
  graphActive: boolean;
  settingsOpen: boolean;
  onActivateItem: (item: KnowledgeRailItem) => void;
  onMoveItem: (item: KnowledgeRailItem, side: KnowledgeRailSide, index?: number, band?: KnowledgeRailBand) => void;
  onOpenSettings: () => void;
};

export function KnowledgeActivityRail({
  side,
  rails,
  onToggleIcon,
  visible,
  graphActive,
  settingsOpen,
  onActivateItem,
  onMoveItem,
  onOpenSettings,
}: Props) {
  const labels = useLayout(state => state.railLabels);
  const drag = useKnowledgeRailDrag();
  const [menu, setMenu] = useState<{ item?: KnowledgeRailItem; band?: KnowledgeRailBand; x: number; y: number } | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const moveRef = useRef(onMoveItem);
  moveRef.current = onMoveItem;

  useEffect(() => () => stopDrag.current?.(), []);

  const slot = rails[side];
  const all = knowledgeRailBands(slot.order, slot.topCount);
  const shown = (item: KnowledgeRailEntry) => !rails.hidden.includes(item);
  const bands = { top: all.top.filter(shown), bottom: all.bottom.filter(shown) };
  const hover = drag?.hover?.side === side ? drag.hover : null;

  function onPointerDown(event: ReactPointerEvent<HTMLButtonElement>, item: KnowledgeRailItem) {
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
      setKnowledgeRailDrag({ item, x, y, hover: hoverAt(x, y, hit) });
    };
    const onKey = (keyboard: KeyboardEvent) => {
      if (keyboard.key !== "Escape") return;
      keyboard.preventDefault();
      keyboard.stopPropagation();
      stop();
    };
    const up = (pointer: PointerEvent) => {
      if (moved) move(pointer);
      const current = currentDrag;
      stop();
      if (!moved || !current) return;
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
      if (current.hover) {
        moveRef.current(current.item, current.hover.side, current.hover.index, current.hover.band);
      }
    };
    stopDrag.current?.();
    const stop = () => {
      stopDrag.current = null;
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", onKey, true);
      document.body.classList.remove("tab-dragging");
      setKnowledgeRailDrag(null);
    };
    stopDrag.current = stop;
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", onKey, true);
  }

  function renderItem(item: KnowledgeRailItem, index: number, band: KnowledgeRailBand, bandCount: number) {
    const meta = KNOWLEDGE_RAIL_META[item];
    const Icon = meta.icon;
    const isPanel = isKnowledgePanelView(item);
    const active = item === "graph" ? graphActive : isPanel && slot.open && slot.active === item;
    const showBefore = hover?.band === band && hover.index === index;
    const showAfter = band === "bottom" && index === bandCount - 1 && hover?.band === "bottom" && hover.index === bandCount;
    return (
      <button
        id={meta.buttonId}
        key={item}
        type="button"
        data-knowledge-rail-item={item}
        title={meta.label}
        aria-label={meta.label}
        aria-pressed={isPanel ? active : undefined}
        aria-current={item === "graph" && active ? "page" : undefined}
        aria-controls={isPanel ? PANEL_ID[side] : undefined}
        onPointerDown={event => onPointerDown(event, item)}
        onClick={() => {
          if (suppressClick.current) return;
          onActivateItem(item);
        }}
        onContextMenu={event => {
          event.preventDefault();
          setMenu({ item, band, x: event.clientX, y: event.clientY });
        }}
        className={cn(railButtonClass(labels, side, active), drag?.item === item && "opacity-40")}
      >
        {showBefore ? <DropLine id={`knowledge-rail-drop-${side}-${band}-${item}`} edge="top" /> : null}
        {showAfter ? <DropLine id={`knowledge-rail-drop-${side}-bottom-end`} edge="bottom" /> : null}
        <Icon id={meta.iconId} size={18} strokeWidth={1.6} aria-hidden="true" />
        {labels ? <span id={meta.captionId} className={railCaption}>{meta.label}</span> : null}
      </button>
    );
  }

  function options(title: string, items: KnowledgeRailEntry[]) {
    if (!items.length) return null;
    return (
      <div key={title} role="group" aria-label={title} className="border-t border-zinc-700 py-1 first:border-0">
        <div className="px-3 py-1 text-xs font-medium text-zinc-400">{title}</div>
        {items.map(item => (
          <button
            id={`knowledge-rail-option-${item}`}
            key={item}
            type="button"
            role="menuitemcheckbox"
            tabIndex={-1}
            aria-checked={shown(item)}
            className="flex h-7 w-full items-center gap-2 px-3 text-left text-xs text-zinc-100 hover:bg-zinc-800 focus-visible:bg-zinc-800 focus-visible:outline-none"
            onClick={() => onToggleIcon(item)}
          >
            <Check size={14} aria-hidden="true" className={cn(!shown(item) && "invisible")} />
            {item === "settings" ? "Settings" : KNOWLEDGE_RAIL_META[item].label}
          </button>
        ))}
      </div>
    );
  }

  const selected = menu?.item;
  const other = otherKnowledgeSide(side);
  return (
    <nav
      id={RAIL_ID[side]}
      tabIndex={0}
      onContextMenu={event => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        setMenu({ x: event.clientX, y: event.clientY });
      }}
      aria-label={side === "left" ? "Knowledge navigation" : "Knowledge secondary navigation"}
      className={cn(
        "flex shrink-0 flex-col items-center overflow-x-hidden overflow-y-auto bg-chrome py-1 select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-400",
        labels ? "w-14 gap-1" : "w-11",
        side === "left" ? "scroll-pb-10 border-r border-zinc-800" : "border-l border-zinc-800",
      )}
    >
      <div id={BAND_ID[side].top} className="contents">
        {bands.top.map((item, index) => renderItem(item, index, "top", bands.top.length))}
      </div>

      <div id={SPACER_ID[side]} className="relative min-h-4 w-full flex-1">
        {hover?.band === "top" && hover.index === bands.top.length ? (
          <span id={`knowledge-rail-drop-zone-${side}-top`} className="pointer-events-none absolute inset-x-0 top-0 h-1/2 bg-sky-500/10">
            <DropLine id={`knowledge-rail-drop-${side}-top-end`} edge="top" />
          </span>
        ) : null}
        {hover?.band === "bottom" && hover.index === 0 ? (
          <span id={`knowledge-rail-drop-zone-${side}-bottom`} className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-sky-500/10">
            {bands.bottom.length === 0 ? <DropLine id={`knowledge-rail-drop-${side}-bottom-start`} edge="bottom" /> : null}
          </span>
        ) : null}
      </div>

      <div id={BAND_ID[side].bottom} className="contents">
        {bands.bottom.map((item, index) => renderItem(item, index, "bottom", bands.bottom.length))}
      </div>

      {side === "left" && visible && shown("settings") ? (
        <div id="knowledge-settings-slot" className="mt-1 flex w-full shrink-0 justify-center border-t border-zinc-800/80 pt-1.5">
          <button
            id="knowledge-open-settings"
            type="button"
            aria-label="Knowledge settings"
            title="Knowledge settings"
            aria-pressed={settingsOpen}
            className={railButtonClass(labels, "left", settingsOpen)}
            onClick={onOpenSettings}
          >
            <Settings id="knowledge-settings-icon" size={20} strokeWidth={1.5} aria-hidden="true" />
            {labels ? <span id="knowledge-settings-caption" className={railCaption}>Settings</span> : null}
          </button>
        </div>
      ) : null}
      {side === "left" && visible && <RailLabelsSwitch id="knowledge-rail-labels" labels={labels} />}

      {visible && menu ? (
        <ContextMenu
          id={`knowledge-rail-menu-${selected ?? side}`}
          label="Customize Knowledge rail"
          className="max-h-[calc(100vh-16px)] w-64 max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain"
          x={menu.x}
          y={menu.y}
          onClose={() => {
            setMenu(null);
            const target = selected && document.getElementById(KNOWLEDGE_RAIL_META[selected].buttonId);
            (target ?? document.getElementById(RAIL_ID[side]))?.focus();
          }}
        >
          {selected && <>
            <ContextMenuItem
              id={`knowledge-rail-menu-side-${selected}`}
              icon={<ArrowLeftRight />}
              label={`Move to ${other} side`}
              onClick={() => {
                setMenu(null);
                onMoveItem(selected, other, undefined, menu.band);
              }}
            />
            <ContextMenuItem
              id={`knowledge-rail-menu-band-${selected}`}
              icon={<ArrowUpDown />}
              label={`Move to ${menu.band === "top" ? "bottom" : "top"}`}
              onClick={() => {
                setMenu(null);
                onMoveItem(selected, side, undefined, menu.band === "top" ? "bottom" : "top");
              }}
            />
          </>}
          {(["left", "right"] as const).map(position => {
            const { order, topCount } = rails[position];
            const { top, bottom } = knowledgeRailBands(order, topCount);
            const title = position === "left" ? "Left" : "Right";
            return [options(title + " / top", top), options(title + " / bottom", bottom)];
          })}
          {options("Left / actions", ["settings"])}
        </ContextMenu>
      ) : null}
    </nav>
  );
}

export function KnowledgeRailDragGhost() {
  const drag = useKnowledgeRailDrag();
  if (!drag) return null;
  return (
    <div
      id="knowledge-rail-drag-ghost"
      className="pointer-events-none fixed z-50 flex max-w-56 items-center rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 shadow-lg"
      style={{ left: drag.x + 10, top: drag.y + 14 }}
    >
      <span id="knowledge-rail-drag-ghost-title" className="truncate">
        {KNOWLEDGE_RAIL_META[drag.item].label}
      </span>
    </div>
  );
}
