import { create } from "zustand";
import { flushWorkspaceState, readState, writeState } from "../workspace-state";

export type ToolId = "projects" | "explorer" | "search" | "scm" | "tasks" | "skills" | "history";
export type SideId = "left" | "right";
export type BottomTab = "terminal" | "agent" | "activity";

export type SideState = {
  open: boolean;
  width: number;
  active: ToolId | null;
  order: ToolId[];
  /** Projects and the file explorer are both showing, projects on the left. */
  withExplorer: boolean;
};

export type LayoutState = {
  left: SideState;
  right: SideState;
  bottomOpen: boolean;
  bottomHeight: number;
  bottomTab: BottomTab;
  zen: boolean;
};

const KEY = "layout";
const TOOLS: ToolId[] = ["projects", "explorer", "search", "scm", "tasks", "skills", "history"];
const LEFT_DEFAULT: ToolId[] = ["projects", "explorer", "search", "scm", "tasks"];
const RIGHT_DEFAULT: ToolId[] = ["skills", "history"];
const BOTTOM_TABS: BottomTab[] = ["terminal", "agent", "activity"];

export const TOOL_LABELS: Record<ToolId, string> = {
  projects: "Projects",
  explorer: "Explorer",
  search: "Search",
  scm: "Source Control",
  tasks: "Tasks",
  skills: "Skills",
  history: "Agent History",
};

export const LAYOUT_LIMITS = {
  side: { min: 180, max: 900, initial: 280 },
  right: { min: 180, max: 900, initial: 400 },
  bottom: { min: 120, max: 900, initial: 260 },
};

const DEFAULTS: LayoutState = {
  left: { open: true, width: LAYOUT_LIMITS.side.initial, active: "explorer", order: [...LEFT_DEFAULT], withExplorer: false },
  right: { open: false, width: LAYOUT_LIMITS.right.initial, active: "skills", order: [...RIGHT_DEFAULT], withExplorer: false },
  bottomOpen: false,
  bottomHeight: LAYOUT_LIMITS.bottom.initial,
  bottomTab: "terminal",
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

function sideFrom(raw: RawSide | undefined, fallback: SideState, limits: { min: number; max: number; initial: number }, order: ToolId[]): SideState {
  const active = activeOf(order, raw?.active ?? fallback.active);
  const withExplorer =
    raw?.withExplorer === true && order.includes("projects") && order.includes("explorer") && (active === "projects" || active === "explorer");
  return {
    open: order.length > 0 && (typeof raw?.open === "boolean" ? raw.open : fallback.open),
    width: clamp(raw?.width, limits),
    active: withExplorer ? "projects" : active,
    order,
    withExplorer,
  };
}

/** The other of Projects and Explorer when both live on this side. */
function pairPartner(slot: SideState, tool: ToolId): ToolId | null {
  if (tool === "projects" && slot.order.includes("explorer")) return "explorer";
  if (tool === "explorer" && slot.order.includes("projects")) return "projects";
  return null;
}

function pairShowing(slot: Pick<SideState, "open" | "active" | "withExplorer">) {
  return slot.open && slot.withExplorer && (slot.active === "projects" || slot.active === "explorer");
}

/** Width of a side before it was stretched to fit projects and files together. */
const widthBeforeFiles = new Map<SideId, number>();

function widened(side: SideId, slot: SideState) {
  const limits = side === "left" ? LAYOUT_LIMITS.side : LAYOUT_LIMITS.right;
  if (slot.width >= 520) return slot.width;
  if (!widthBeforeFiles.has(side)) widthBeforeFiles.set(side, slot.width);
  return clamp(560, limits);
}

function restoredWidth(side: SideId, slot: SideState) {
  const previous = widthBeforeFiles.get(side);
  widthBeforeFiles.delete(side);
  return previous ?? slot.width;
}

/** Stretches a side so the project tree and file explorer can sit next to each other. */
export function expandSideForFiles(side: SideId) {
  const slot = useLayout.getState()[side];
  const width = widened(side, slot);
  if (width !== slot.width) useLayout.getState().setSideWidth(side, width);
}

/** Puts a side back to the width it had before the file explorer opened beside projects. */
export function collapseSideAfterFiles(side: SideId) {
  if (!widthBeforeFiles.has(side)) return;
  const slot = useLayout.getState()[side];
  useLayout.getState().setSideWidth(side, restoredWidth(side, slot));
}

/** Drops the paired explorer when one of the two tools has left this side. */
function clearPair(slot: SideState): SideState {
  if (!slot.withExplorer) return slot;
  if (!slot.order.includes("projects") || !slot.order.includes("explorer")) return { ...slot, withExplorer: false };
  if (slot.active !== "projects" && slot.active !== "explorer") return { ...slot, withExplorer: false };
  return slot.active === "projects" ? slot : { ...slot, active: "projects" };
}

/** True when that tool is visible, including when Projects and Explorer are both open. */
export function toolIsShowing(slot: Pick<SideState, "open" | "active" | "withExplorer">, tool: ToolId) {
  if (!slot.open || !slot.active) return false;
  if (pairShowing(slot) && (tool === "projects" || tool === "explorer")) return true;
  return slot.active === tool;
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
  /** Opens a tool, or closes it when it is already showing. Projects and Explorer can stay open together. */
  toggleTool: (tool: ToolId) => void;
  showTool: (tool: ToolId) => void;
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
      const partner = pairPartner(slot, tool);
      if (state.zen) {
        update({ zen: false, [side]: { ...slot, open: true, active: tool, withExplorer: false } });
        return;
      }
      if (pairShowing(slot) && partner && (tool === "projects" || tool === "explorer")) {
        update({ [side]: { ...slot, open: true, active: partner, withExplorer: false, width: restoredWidth(side, slot) } });
        return;
      }
      if (slot.open && slot.active === tool) {
        update({
          [side]: { ...slot, open: false, withExplorer: false, width: pairShowing(slot) ? restoredWidth(side, slot) : slot.width },
        });
        return;
      }
      if (partner && slot.open && slot.active === partner) {
        update({ [side]: { ...slot, open: true, active: "projects", withExplorer: true, width: widened(side, slot) } });
        return;
      }
      update({ [side]: { ...slot, open: true, active: tool, withExplorer: false } });
    },
    showTool: (tool) => {
      const state = get();
      const side = sideOf(state, tool);
      if (!side) return;
      const slot = state[side];
      const partner = pairPartner(slot, tool);
      const keepPair = pairShowing(slot) && (tool === "projects" || tool === "explorer");
      const join = partner !== null && slot.open && slot.active === partner;
      const withExplorer = keepPair || join;
      update({
        zen: false,
        [side]: {
          ...slot,
          open: true,
          active: withExplorer ? "projects" : tool,
          withExplorer,
          width: join && !pairShowing(slot) ? widened(side, slot) : slot.width,
        },
      });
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
        [from]: clearPair({
          ...state[from],
          order: sourceOrder,
          open: sourceOrder.length > 0 ? state[from].open : false,
          active: state[from].active === tool ? (sourceOrder[0] ?? null) : state[from].active,
        }),
        [side]: {
          ...state[side],
          order: destination,
          open: true,
          active: tool,
          withExplorer: false,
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
