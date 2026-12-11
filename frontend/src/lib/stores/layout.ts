import { create } from "zustand";
import { flushWorkspaceState, readState, writeState } from "../workspace-state";

export type ToolId = "projects" | "explorer" | "search" | "scm" | "tasks" | "skills" | "history" | "chatstats" | "acpx";
export type SideId = "left" | "right";
export type BottomTab = "terminal" | "agent" | "activity";

export type SideState = {
  open: boolean;
  width: number;
  active: ToolId | null;
  order: ToolId[];
};

export type LayoutState = {
  left: SideState;
  right: SideState;
  bottomOpen: boolean;
  bottomHeight: number;
  bottomTab: BottomTab;
  /** Keyboard shortcuts covers the primary side bar. It is not a reorderable tool. */
  shortcutsOpen: boolean;
  zen: boolean;
};

const KEY = "layout";
const TOOLS: ToolId[] = ["projects", "explorer", "search", "scm", "tasks", "skills", "history", "chatstats", "acpx"];
const LEFT_DEFAULT: ToolId[] = ["projects", "explorer", "search", "scm", "tasks"];
const RIGHT_DEFAULT: ToolId[] = ["skills", "history", "chatstats", "acpx"];
const BOTTOM_TABS: BottomTab[] = ["terminal", "agent", "activity"];

export const TOOL_LABELS: Record<ToolId, string> = {
  projects: "Projects",
  explorer: "Explorer",
  search: "Search",
  scm: "Source Control",
  tasks: "Tasks",
  skills: "Skills",
  history: "Agent History",
  chatstats: "Chat Stats",
  acpx: "ACPX Test",
};

export const LAYOUT_LIMITS = {
  side: { min: 180, max: 900, initial: 280 },
  right: { min: 180, max: 900, initial: 400 },
  bottom: { min: 120, max: 900, initial: 260 },
};

const DEFAULTS: LayoutState = {
  left: { open: true, width: LAYOUT_LIMITS.side.initial, active: "explorer", order: [...LEFT_DEFAULT] },
  right: { open: false, width: LAYOUT_LIMITS.right.initial, active: "skills", order: [...RIGHT_DEFAULT] },
  bottomOpen: false,
  bottomHeight: LAYOUT_LIMITS.bottom.initial,
  bottomTab: "terminal",
  shortcutsOpen: false,
  zen: false,
};

function clamp(value: unknown, limits: { min: number; max: number; initial: number }) {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(limits.max, Math.max(limits.min, Math.round(value))) : limits.initial;
}

function isTool(value: unknown): value is ToolId {
  return typeof value === "string" && TOOLS.includes(value as ToolId);
}

export function isToolId(value: unknown): value is ToolId {
  return isTool(value);
}

function readOrder(value: unknown) {
  if (!Array.isArray(value)) return null;
  const order: ToolId[] = [];
  for (const item of value) {
    if (isTool(item) && !order.includes(item)) order.push(item);
  }
  return order;
}

/** Each tool lives on one side. Missing tools are appended to the side they start on. */
function assignTools(leftOrder: ToolId[], rightOrder: ToolId[]) {
  const seen = new Set<ToolId>();
  const left: ToolId[] = [];
  const right: ToolId[] = [];
  for (const tool of leftOrder) {
    if (seen.has(tool)) continue;
    seen.add(tool);
    left.push(tool);
  }
  for (const tool of rightOrder) {
    if (seen.has(tool)) continue;
    seen.add(tool);
    right.push(tool);
  }
  for (const tool of TOOLS) {
    if (seen.has(tool)) continue;
    if (LEFT_DEFAULT.includes(tool)) left.push(tool);
    else right.push(tool);
  }
  return { left, right };
}

function activeOf(order: ToolId[], active: unknown): ToolId | null {
  if (order.length === 0) return null;
  return isTool(active) && order.includes(active) ? active : order[0];
}

type RawSide = { open?: unknown; width?: unknown; active?: unknown; order?: unknown; withExplorer?: unknown };

/** Older layouts stored `withExplorer` when Projects and Explorer shared a side. That flag is ignored; a side keeps one active tool. */
function sideFrom(raw: RawSide | undefined, fallback: SideState, limits: { min: number; max: number; initial: number }, order: ToolId[]): SideState {
  return {
    open: order.length > 0 && (typeof raw?.open === "boolean" ? raw.open : fallback.open),
    width: clamp(raw?.width, limits),
    active: activeOf(order, raw?.active ?? fallback.active),
    order,
  };
}

/** True when that tool is the one this side is showing. */
export function toolIsShowing(slot: Pick<SideState, "open" | "active">, tool: ToolId) {
  return Boolean(slot.open && slot.active === tool);
}

let scope: string | null = null;

function scopedKey(project: string | null) {
  return project ? `${KEY}:${project}` : KEY;
}

type RawLayout = {
  left?: RawSide;
  right?: RawSide;
  sideView?: unknown;
  sideOpen?: unknown;
  sideWidth?: unknown;
  agentOpen?: unknown;
  agentWidth?: unknown;
  bottomOpen?: unknown;
  bottomHeight?: unknown;
  bottomTab?: unknown;
  shortcutsOpen?: unknown;
};

/** Reads the saved layout for a project, then the last layout used anywhere. Older files that stored one side and a separate agent panel are mapped onto the two sides. */
export function savedLayout(project: string | null = null): LayoutState {
  const raw = readState<RawLayout | null>(scopedKey(project), null) ?? readState<RawLayout | null>(KEY, null) ?? {};
  const modern = raw.left !== undefined || raw.right !== undefined;
  const orders = modern
    ? assignTools(readOrder(raw.left?.order) ?? [...LEFT_DEFAULT], readOrder(raw.right?.order) ?? [...RIGHT_DEFAULT])
    : assignTools(
        [...LEFT_DEFAULT],
        [...RIGHT_DEFAULT],
      );
  const leftActive = modern ? raw.left?.active : isTool(raw.sideView) ? raw.sideView : DEFAULTS.left.active;
  const rightActive = modern ? raw.right?.active : null;
  return {
    left: sideFrom(
      modern ? raw.left : { open: raw.sideOpen, width: raw.sideWidth, active: leftActive },
      DEFAULTS.left,
      LAYOUT_LIMITS.side,
      orders.left,
    ),
    right: sideFrom(
      modern ? raw.right : { open: raw.agentOpen, width: raw.agentWidth, active: rightActive },
      DEFAULTS.right,
      LAYOUT_LIMITS.right,
      orders.right,
    ),
    bottomOpen: typeof raw.bottomOpen === "boolean" ? raw.bottomOpen : DEFAULTS.bottomOpen,
    bottomHeight: clamp(raw.bottomHeight, LAYOUT_LIMITS.bottom),
    bottomTab: BOTTOM_TABS.includes(raw.bottomTab as BottomTab) ? (raw.bottomTab as BottomTab) : DEFAULTS.bottomTab,
    shortcutsOpen: raw.shortcutsOpen === true,
    zen: false,
  };
}

export function sideOf(state: Pick<LayoutState, "left" | "right">, tool: ToolId): SideId | null {
  if (state.left.order.includes(tool)) return "left";
  if (state.right.order.includes(tool)) return "right";
  return null;
}

export function otherSide(side: SideId): SideId {
  return side === "left" ? "right" : "left";
}

type LayoutStore = LayoutState & {
  /** Loads the layout saved for `project` (a `projectKey`), or the global layout. */
  hydrate: (project?: string | null) => void;
  update: (patch: Partial<LayoutState>) => void;
  setSideWidth: (side: SideId, width: number) => void;
  /** Opens a tool, or closes it when it is already showing. A side shows one tool at a time. */
  toggleTool: (tool: ToolId) => void;
  showTool: (tool: ToolId) => void;
  /** Opens the keyboard shortcuts panel on the primary side, or closes that side when it is already showing. */
  toggleShortcuts: () => void;
  /** Opens the keyboard shortcuts panel on the primary side. */
  showShortcuts: () => void;
  toggleSide: (side: SideId) => void;
  /** Moves a tool to `side`, inserting it at `index` in that side's order. Moving onto a side opens it. */
  moveTool: (tool: ToolId, side: SideId, index?: number) => void;
  toggleBottom: (tab?: BottomTab) => void;
  toggleZen: () => void;
};

function save(state: LayoutState) {
  const rest = {
    left: state.left,
    right: state.right,
    bottomOpen: state.bottomOpen,
    bottomHeight: state.bottomHeight,
    bottomTab: state.bottomTab,
    shortcutsOpen: state.shortcutsOpen,
  };
  writeState(KEY, rest);
  if (scope) writeState(scopedKey(scope), rest);
}

function place(order: ToolId[], tool: ToolId, index: number) {
  const from = order.indexOf(tool);
  const next = order.filter((item) => item !== tool);
  const at = from >= 0 && from < index ? index - 1 : index;
  next.splice(Math.max(0, Math.min(at, next.length)), 0, tool);
  return next;
}

export const useLayout = create<LayoutStore>((set, get) => {
  const update = (patch: Partial<LayoutState>) => {
    set(patch);
    save(get());
  };
  return {
    ...DEFAULTS,
    left: { ...DEFAULTS.left, order: [...DEFAULTS.left.order] },
    right: { ...DEFAULTS.right, order: [...DEFAULTS.right.order] },
    hydrate: (project = null) => {
      scope = project;
      set({ ...savedLayout(project), zen: get().zen });
    },
    update,
    setSideWidth: (side, width) => {
      const limits = side === "left" ? LAYOUT_LIMITS.side : LAYOUT_LIMITS.right;
      const current = get()[side];
      update({ [side]: { ...current, width: clamp(width, limits) } });
    },
    toggleTool: (tool) => {
      const state = get();
      const side = sideOf(state, tool);
      if (!side) return;
      const slot = state[side];
      if (state.shortcutsOpen && side === "left") {
        update({ zen: false, shortcutsOpen: false, [side]: { ...slot, open: true, active: tool } });
        return;
      }
      if (state.zen) {
        update({ zen: false, [side]: { ...slot, open: true, active: tool } });
        return;
      }
      if (slot.open && slot.active === tool) {
        update({ [side]: { ...slot, open: false } });
        return;
      }
      update({ [side]: { ...slot, open: true, active: tool } });
    },
    showTool: (tool) => {
      const state = get();
      const side = sideOf(state, tool);
      if (!side) return;
      const slot = state[side];
      update({ zen: false, ...(side === "left" ? { shortcutsOpen: false } : {}), [side]: { ...slot, open: true, active: tool } });
    },
    toggleShortcuts: () => {
      const state = get();
      const showing = state.shortcutsOpen && state.left.open && !state.zen;
      if (showing) {
        update({ shortcutsOpen: false, left: { ...state.left, open: false } });
        return;
      }
      update({ zen: false, shortcutsOpen: true, left: { ...state.left, open: true } });
    },
    showShortcuts: () => {
      const left = get().left;
      update({ zen: false, shortcutsOpen: true, left: { ...left, open: true } });
    },
    toggleSide: (side) => {
      const slot = get()[side];
      if (slot.order.length === 0) return;
      const open = !slot.open;
      update({
        zen: false,
        [side]: { ...slot, open, active: open ? (slot.active ?? slot.order[0]) : slot.active },
      });
    },
    moveTool: (tool, side, index) => {
      const state = get();
      const from = sideOf(state, tool);
      if (!from) return;
      const destination = place(state[side].order, tool, index ?? state[side].order.length + (from === side ? 0 : 1));
      if (from === side) {
        const current = state[side].order;
        if (destination.length === current.length && destination.every((item, at) => item === current[at])) return;
        update({ [side]: { ...state[side], order: destination } });
        void flushWorkspaceState();
        return;
      }
      const sourceOrder = state[from].order.filter((item) => item !== tool);
      const limits = side === "left" ? LAYOUT_LIMITS.side : LAYOUT_LIMITS.right;
      update({
        zen: false,
        ...(side === "left" ? { shortcutsOpen: false } : {}),
        [from]: {
          ...state[from],
          order: sourceOrder,
          open: sourceOrder.length > 0 ? state[from].open : false,
          active: state[from].active === tool ? (sourceOrder[0] ?? null) : state[from].active,
        },
        [side]: {
          ...state[side],
          order: destination,
          open: true,
          active: tool,
          width: clamp(state[side].width, limits),
        },
      });
      void flushWorkspaceState();
    },
    toggleBottom: (tab) => {
      const { bottomOpen, bottomTab } = get();
      if (tab && bottomOpen && bottomTab !== tab) {
        update({ bottomTab: tab, zen: false });
        return;
      }
      update({ bottomOpen: !bottomOpen, bottomTab: tab ?? bottomTab, zen: false });
    },
    toggleZen: () => set({ zen: !get().zen }),
  };
});
