import { migrateSidekick, type SidekickView } from "../sidekick-navigation";
import { create } from "zustand";
import { flushWorkspaceState, readState, writeState } from "../workspace-state";

export type ToolId = EditorToolId | typeof BOTTOM_DEFAULT[number];
export type EditorToolId = "codeGraph" | "projects" | "explorer" | "search" | "scm" | "pullRequests" | "issues" | "tasks" | "skills" | "plugins" | "history" | "sidekick" | "logs" | "usage" | "models" | "modes" | "endpointer" | "connect";
export type LogsTab = "completion" | "focus" | "worktree" | "daemon" | "daemonTest" | "sessions" | "usage" | "processes";
export type SideId = "left" | "right";
/** Where an activity-rail icon sits on its side. */
export type RailBand = "top" | "bottom";
export type RailItem = ToolId | "bottom-panel";
export const RAIL_ACTIONS = ["labels", "shortcuts", "help", "settings"] as const;
export type RailAction = typeof RAIL_ACTIONS[number];
export type RailEntry = RailItem | RailAction;
type RailPreferences = { hidden: RailEntry[]; actions: RailAction[] };

function readRailPreferences(): RailPreferences {
  const raw = readState<Partial<RailPreferences>>("railPreferences", {});
  const actions = Array.isArray(raw?.actions) ? raw.actions.filter(id => RAIL_ACTIONS.includes(id)) : [];
  const hidden = Array.isArray(raw?.hidden) ? raw.hidden : [];
  return {
    actions: [...new Set([...actions, ...RAIL_ACTIONS])],
    hidden: hidden.filter(id => isTool(id) || id === "bottom-panel" || RAIL_ACTIONS.some(action => action === id)),
  };
}

type BottomDock = { side: SideId; band: RailBand; index: number };

export type SideState = {
  open: boolean;
  width: number;
  active: ToolId | null;
  /** Every tool on this side. The first `topCount` icons sit at the top of the rail; the rest sit at the bottom. */
  order: ToolId[];
  /** Icons before this index are at the top of the rail. Older layouts omit it and keep every icon at the top. */
  topCount: number;
};

export type LayoutState = {
  sidekickView?: SidekickView;
  logsTab: LogsTab;
  left: SideState;
  right: SideState;
  projectsExplorerProjectId: string | null;
  projectsExplorerWidth: number;
  projectsExplorerSync: boolean;
  bottomOpen: boolean;
  bottomInRail: boolean;
  bottomDock: BottomDock;
  /** Header stays visible; the body is hidden and the panel shrinks to the tab bar. */
  bottomCollapsed: boolean;
  bottomHeight: number;
  bottomTab: ToolId | null;
  bottomTools: ToolId[];
  /** Width of the terminal list beside the shell. */
  terminalTabsWidth: number;
  zen: boolean;
};

const KEY = "layout";
/** Activity-rail captions. Stored beside the shared layout. */
const RAIL_LABELS_KEY = "railLabels";
const LEFT_TOP: ToolId[] = ["projects", "explorer", "search", "codeGraph", "scm", "pullRequests", "issues", "tasks", "endpointer"];
const LEFT_BOTTOM: ToolId[] = ["connect"];
const LEFT_DEFAULT = [...LEFT_TOP, ...LEFT_BOTTOM];
const RIGHT_TOP: ToolId[] = ["skills", "plugins", "history", "sidekick", "usage", "models", "modes"];
const RIGHT_BOTTOM: ToolId[] = ["logs"];
const RIGHT_DEFAULT = [...RIGHT_TOP, ...RIGHT_BOTTOM];
const BOTTOM_DEFAULT = ["terminal", "errors"] as const;
const RAIL_DEFAULT = [...LEFT_DEFAULT, ...RIGHT_DEFAULT];
const TOOLS = [...RAIL_DEFAULT, ...BOTTOM_DEFAULT];

export const TOOL_LABELS: Record<ToolId, string> = {
  terminal: "Terminal",
  errors: "Errors",
  logs: "Logs",
  projects: "Projects",
  explorer: "Explorer",
  codeGraph: "Code Graph",
  search: "Search",
  scm: "Source Control",
  pullRequests: "Pull Request",
  issues: "Issues",
  tasks: "Tasks",
  skills: "Skills",
  plugins: "Plugins",
  history: "Agent History",
  connect: "Connect",
  sidekick: "Sidekick",
  usage: "AI Usage",
  models: "Models",
  modes: "Modes",
  endpointer: "Endpointer",
};

export const LAYOUT_LIMITS = {
  side: { min: 180, max: 900, initial: 280 },
  right: { min: 180, max: 900, initial: 400 },
  bottom: { min: 120, max: 900, initial: 260 },
  terminalTabs: { min: 140, max: 480, initial: 176 },
};

const DEFAULTS: LayoutState = {
  logsTab: "completion",
  left: { open: true, width: LAYOUT_LIMITS.side.initial, active: "explorer", order: [...LEFT_DEFAULT], topCount: LEFT_TOP.length },
  right: { open: false, width: LAYOUT_LIMITS.right.initial, active: "skills", order: [...RIGHT_DEFAULT], topCount: RIGHT_TOP.length },
  projectsExplorerProjectId: null,
  projectsExplorerWidth: LAYOUT_LIMITS.side.initial,
  projectsExplorerSync: false,
  bottomOpen: false,
  bottomInRail: false,
  bottomDock: { side: "right", band: "bottom", index: 0 },
  bottomCollapsed: false,
  bottomHeight: LAYOUT_LIMITS.bottom.initial,
  bottomTab: "terminal",
  bottomTools: [...BOTTOM_DEFAULT],
  terminalTabsWidth: LAYOUT_LIMITS.terminalTabs.initial,
  zen: false,
};

function readRailLabels() {
  return readState<unknown>(RAIL_LABELS_KEY, false) === true;
}

function clamp(value: unknown, limits: { min: number; max: number; initial: number }) {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(limits.max, Math.max(limits.min, Math.round(value))) : limits.initial;
}

function isTool(value: unknown): value is ToolId {
  return typeof value === "string" && TOOLS.includes(value as ToolId);
}

export function isEditorTool(value: unknown): value is EditorToolId {
  return isTool(value) && RAIL_DEFAULT.includes(value);
}

export function isToolId(value: unknown): value is ToolId {
  return isTool(value);
}

function readOrder(raw: RawSide | undefined, fallback: ToolId[]) {
  const value = Array.isArray(raw?.order) ? raw.order : fallback;
  const boundary = clampTopCount(raw?.topCount, value.length);
  let topCount = 0;
  const order: ToolId[] = [];
  for (const [index, item] of value.entries()) {
    if (!isTool(item) || order.includes(item)) continue;
    order.push(item);
    if (index < boundary) topCount++;
  }
  return { order, topCount };
}

/** Keeps `topCount` inside the order. A missing or bad value means every icon is at the top. */
function clampTopCount(value: unknown, length: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return length;
  return Math.max(0, Math.min(length, Math.round(value)));
}

function sameTools(left: ToolId[], right: ToolId[]) {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/** Each tool lives on one side. Missing tools join their default rail band. */
function assignTools(leftOrder: ToolId[], rightOrder: ToolId[], leftTop: number, rightTop: number) {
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
  const extrasLeft: ToolId[] = [];
  const extrasRight: ToolId[] = [];
  for (const tool of RAIL_DEFAULT) {
    if (seen.has(tool)) continue;
    if (LEFT_BOTTOM.includes(tool)) left.push(tool);
    else if (LEFT_TOP.includes(tool)) extrasLeft.push(tool);
    else if (RIGHT_BOTTOM.includes(tool)) right.push(tool);
    else extrasRight.push(tool);
  }
  const lt = clampTopCount(leftTop, left.length);
  const rt = clampTopCount(rightTop, right.length);
  return {
    left: [...left.slice(0, lt), ...extrasLeft, ...left.slice(lt)],
    right: [...right.slice(0, rt), ...extrasRight, ...right.slice(rt)],
    leftTop: lt + extrasLeft.length,
    rightTop: rt + extrasRight.length,
  };
}

function activeOf(order: ToolId[], active: unknown): ToolId | null {
  if (order.length === 0) return null;
  return isTool(active) && order.includes(active) ? active : order[0];
}

type RawSide = { open?: unknown; width?: unknown; active?: unknown; order?: unknown; topCount?: unknown; withExplorer?: unknown };

/** Older layouts stored `withExplorer` when Projects and Explorer shared a side. That flag is ignored; a side keeps one active tool. */
function sideFrom(raw: RawSide | undefined, fallback: SideState, limits: { min: number; max: number; initial: number }, order: ToolId[], topCount: number): SideState {
  return {
    open: order.length > 0 && (typeof raw?.open === "boolean" ? raw.open : fallback.open),
    width: clamp(raw?.width, limits),
    active: activeOf(order, raw?.active ?? fallback.active),
    order,
    topCount: clampTopCount(topCount, order.length),
  };
}

/** True when that tool is the one this side is showing. */
export function toolIsShowing(slot: Pick<SideState, "open" | "active">, tool: ToolId) {
  return Boolean(slot.open && slot.active === tool);
}

/** The first load applies the saved layout. Later calls leave it alone so switching projects does not move panels. */
let layoutHydrated = false;

type RawLayout = {
  sidekickView?: SidekickView;
  logsTab?: unknown;
  left?: RawSide;
  right?: RawSide;
  projectsExplorerProjectId?: unknown;
  projectsExplorerWidth?: unknown;
  projectsExplorerSync?: unknown;
  sideView?: unknown;
  sideOpen?: unknown;
  sideWidth?: unknown;
  agentOpen?: unknown;
  agentWidth?: unknown;
  bottomOpen?: unknown;
  bottomInRail?: unknown;
  bottomDock?: Partial<BottomDock>;
  bottomCollapsed?: unknown;
  bottomHeight?: unknown;
  bottomTab?: unknown;
  bottomTools?: unknown;
  terminalTabsWidth?: unknown;
  /** Older layouts covered the primary side bar with keyboard shortcuts. The view is an editor tab now. */
  shortcutsOpen?: unknown;
};

function legacyLog(tool: unknown): LogsTab | undefined {
  if (tool === "agent") return "daemon";
  if (tool === "completion" || tool === "focus") return tool;
}

/** Keep a deliberate rail move. The old built-in bottom tabs join the default right rail. */
function migrateLogs(raw: RawLayout): LogsTab {
  const { logsTab } = raw;
  if (logsTab === "acpx" || logsTab === "paseo") return "daemon";
  if (logsTab === "completion" || logsTab === "focus" || logsTab === "worktree" || logsTab === "daemon" || logsTab === "daemonTest" || logsTab === "sessions" || logsTab === "usage" || logsTab === "processes") return logsTab;
  const sides = [raw.left, raw.right];
  const bottom = { active: raw.bottomTab, open: raw.bottomOpen && !raw.bottomCollapsed };
  const slots = [...sides, bottom];
  const selected = slots.find(slot => slot?.open && legacyLog(slot.active)) ?? slots.find(slot => legacyLog(slot?.active));
  const tab = legacyLog(selected?.active) ?? DEFAULTS.logsTab;
  const moved = sides.find(side => side?.open && legacyLog(side.active)) ??
    sides.find(side => Array.isArray(side?.order) && side.order.some(legacyLog));
  if (moved && Array.isArray(moved.order)) {
    moved.order = moved.order.map(tool => legacyLog(tool) ? "logs" : tool);
    if (legacyLog(moved.active)) moved.active = "logs";
  }
  if (bottom.open && legacyLog(bottom.active)) {
    raw.bottomOpen = false;
    const owner = moved ?? (raw.right ??= {});
    if (!owner.open) {
      owner.open = true;
      owner.active = "logs";
    }
  }
  return tab;
}

/** Reads the shared layout. Older files that stored one side and a separate agent panel are mapped onto the two sides. Per-project copies are left in the file and ignored. */
export function savedLayout(): LayoutState {
  const raw: RawLayout = migrateSidekick(readState<RawLayout | null>(KEY, null) ?? {});
  if (raw.left === undefined && raw.right === undefined) {
    raw.left = { open: raw.sideOpen, width: raw.sideWidth, active: isTool(raw.sideView) ? raw.sideView : DEFAULTS.left.active };
    raw.right = { open: raw.agentOpen, width: raw.agentWidth };
  }
  const logsTab = migrateLogs(raw);
  for (const side of [raw.left, raw.right]) {
    if (side?.active === "acpx" || side?.active === "paseo") side.active = "logs";
  }
  if (raw.bottomTab === "acpx" || raw.bottomTab === "paseo") raw.bottomTab = "logs";
  const leftOrder = readOrder(raw.left, LEFT_TOP);
  const rightOrder = readOrder(raw.right, RIGHT_TOP);
  const orders = assignTools(leftOrder.order, rightOrder.order, leftOrder.topCount, rightOrder.topCount);
  // Older layouts only saved extra bottom tabs. Restore built-ins unless explicitly moved.
  const saved = Array.isArray(raw.bottomTools) ? raw.bottomTools.filter(isTool) : [];
  const missing = BOTTOM_DEFAULT.filter(id => !orders.left.includes(id) && !orders.right.includes(id) && !saved.includes(id));
  const bottomTools = [...new Set([...missing, ...saved])];
  for (const side of ["left", "right"] as const) {
    const boundary = side === "left" ? "leftTop" : "rightTop";
    const remaining = (id: ToolId) => !bottomTools.includes(id);
    orders[boundary] = orders[side].slice(0, orders[boundary]).filter(remaining).length;
    orders[side] = orders[side].filter(remaining);
  }
  return {
    sidekickView: raw.sidekickView,
    logsTab,
    left: sideFrom(raw.left, DEFAULTS.left, LAYOUT_LIMITS.side, orders.left, orders.leftTop),
    right: sideFrom(raw.right, DEFAULTS.right, LAYOUT_LIMITS.right, orders.right, orders.rightTop),
    projectsExplorerProjectId: typeof raw.projectsExplorerProjectId === "string" && raw.projectsExplorerProjectId.trim() ? raw.projectsExplorerProjectId : null,
    projectsExplorerWidth: clamp(raw.projectsExplorerWidth, LAYOUT_LIMITS.side),
    projectsExplorerSync: typeof raw.projectsExplorerSync === "boolean" ? raw.projectsExplorerSync : DEFAULTS.projectsExplorerSync,
    bottomOpen: typeof raw.bottomOpen === "boolean" ? raw.bottomOpen : DEFAULTS.bottomOpen,
    bottomInRail: raw.bottomInRail === true,
    bottomDock: {
      side: raw.bottomDock?.side === "left" ? "left" : "right",
      band: raw.bottomDock?.band === "top" ? "top" : "bottom",
      index: Math.max(0, Math.trunc(Number(raw.bottomDock?.index) || 0)),
    },
    bottomCollapsed: typeof raw.bottomCollapsed === "boolean" ? raw.bottomCollapsed : DEFAULTS.bottomCollapsed,
    bottomHeight: clamp(raw.bottomHeight, LAYOUT_LIMITS.bottom),
    bottomTools,
    bottomTab: activeOf(bottomTools, raw.bottomTab),
    terminalTabsWidth: clamp(raw.terminalTabsWidth, LAYOUT_LIMITS.terminalTabs),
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
  /** Small captions under activity-rail icons. */
  railLabels: boolean;
  railPreferences: RailPreferences;
  toggleRailEntry: (id: RailEntry) => void;
  moveRailAction: (id: RailAction, index: number) => void;
  /** Loads the shared layout once. Switching projects does not change it. */
  hydrate: () => void;
  update: (patch: Partial<LayoutState>) => void;
  setSideWidth: (side: SideId, width: number) => void;
  toggleProjectsExplorer: (projectId: string) => void;
  closeProjectsExplorer: () => void;
  setProjectsExplorerWidth: (width: number) => void;
  syncProjectsExplorer: (projectId: string) => void;
  toggleProjectsExplorerSync: (activeProjectId: string | null) => void;
  /** Opens a tool, or closes it when it is already showing. A side shows one tool at a time. */
  toggleTool: (tool: ToolId) => void;
  showTool: (tool: ToolId) => void;
  toggleSide: (side: SideId) => void;
  /** Moves a tool to `side`, inserting it at `index` in that side's top or bottom band. Moving onto a side opens it. */
  moveTool: (tool: RailItem, side: SideId, index?: number, band?: RailBand) => void;
  moveToBottom: (tool: ToolId, index?: number) => void;
  toggleBottom: (tab?: ToolId) => void;
  toggleBottomCollapsed: () => void;
  toggleZen: () => void;
  toggleRailLabels: () => void;
};

function save(state: LayoutState) {
  writeState(KEY, {
    sidekickView: state.sidekickView,
    logsTab: state.logsTab,
    left: state.left,
    right: state.right,
    projectsExplorerProjectId: state.projectsExplorerProjectId,
    projectsExplorerWidth: state.projectsExplorerWidth,
    projectsExplorerSync: state.projectsExplorerSync,
    bottomOpen: state.bottomOpen,
    bottomInRail: state.bottomInRail,
    bottomDock: state.bottomDock,
    bottomCollapsed: state.bottomCollapsed,
    bottomHeight: state.bottomHeight,
    bottomTab: state.bottomTab,
    bottomTools: state.bottomTools,
    terminalTabsWidth: state.terminalTabsWidth,
  });
}

function railBands(order: ToolId[], topCount: number) {
  const count = clampTopCount(topCount, order.length);
  return { top: order.slice(0, count), bottom: order.slice(count) };
}

function place<T extends string>(order: T[], tool: T, index: number) {
  const from = order.indexOf(tool);
  const next = order.filter((item) => item !== tool);
  const at = from >= 0 && from < index ? index - 1 : index;
  next.splice(Math.max(0, Math.min(at, next.length)), 0, tool);
  return next;
}

export const useLayout = create<LayoutStore>((set, get) => {
  const update = (patch: Partial<LayoutState>) => {
    // The docked panel and tools on its side share one slot, including shortcut opens.
    const current = get();
    if ((patch.bottomInRail ?? current.bottomInRail) && (patch.bottomOpen ?? current.bottomOpen)) {
      const side = (patch.bottomDock ?? current.bottomDock).side;
      if (patch[side]?.open) patch = { ...patch, bottomOpen: false };
      else if (current[side].open && !patch[side]) patch = { ...patch, [side]: { ...current[side], open: false } };
    }
    set(patch);
    save(get());
  };
  const saveRailPreferences = (railPreferences: RailPreferences) => {
    set({ railPreferences });
    writeState("railPreferences", railPreferences);
  };
  return {
    ...DEFAULTS,
    left: { ...DEFAULTS.left, order: [...DEFAULTS.left.order] },
    right: { ...DEFAULTS.right, order: [...DEFAULTS.right.order] },
    railLabels: false,
    railPreferences: { hidden: [], actions: [...RAIL_ACTIONS] },
    toggleRailEntry: (id) => {
      const { hidden, actions } = get().railPreferences;
      saveRailPreferences({ actions, hidden: hidden.includes(id) ? hidden.filter(item => item !== id) : [...hidden, id] });
    },
    moveRailAction: (id, index) => {
      const { hidden, actions } = get().railPreferences;
      saveRailPreferences({ hidden, actions: place(actions, id, index) });
    },
    hydrate: () => {
      if (layoutHydrated) return;
      layoutHydrated = true;
      set({ ...savedLayout(), zen: get().zen, railLabels: readRailLabels(), railPreferences: readRailPreferences() });
    },
    update,
    setSideWidth: (side, width) => {
      const limits = side === "left" ? LAYOUT_LIMITS.side : LAYOUT_LIMITS.right;
      const current = get()[side];
      update({ [side]: { ...current, width: clamp(width, limits) } });
    },
    toggleProjectsExplorer: (projectId) => {
      const next = get().projectsExplorerProjectId === projectId ? null : projectId;
      update({ projectsExplorerProjectId: next, projectsExplorerSync: false });
    },
    closeProjectsExplorer: () => {
      if (get().projectsExplorerProjectId !== null) update({ projectsExplorerProjectId: null });
    },
    setProjectsExplorerWidth: (width) => {
      update({ projectsExplorerWidth: clamp(width, LAYOUT_LIMITS.side) });
    },
    syncProjectsExplorer: (projectId) => {
      const state = get();
      if (!state.projectsExplorerSync || state.projectsExplorerProjectId === null) return;
      if (state.projectsExplorerProjectId === projectId) return;
      update({ projectsExplorerProjectId: projectId });
    },
    toggleProjectsExplorerSync: (activeProjectId) => {
      const next = !get().projectsExplorerSync;
      if (next && activeProjectId) {
        update({ projectsExplorerSync: true, projectsExplorerProjectId: activeProjectId });
        return;
      }
      update({ projectsExplorerSync: next });
    },
    toggleTool: (tool) => {
      const state = get();
      const side = sideOf(state, tool);
      if (!side) return state.toggleBottom(tool);
      const slot = state[side];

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
      if (!side) return update({ bottomTab: tool, bottomOpen: true, bottomCollapsed: false, zen: false });
      const slot = state[side];

      if (!state.zen && slot.open && slot.active === tool) return;
      update({ zen: false, [side]: { ...slot, open: true, active: tool } });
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
    moveToBottom: (tool, bottomIndex) => {
      const state = get();
      const from = sideOf(state, tool);
      if (!from) return;
      const slot = state[from];
      const index = slot.order.indexOf(tool);
      const order = slot.order.filter(id => id !== tool);
      const dock = state.bottomDock;
      const band = index < slot.topCount ? "top" : "bottom";
      const beforeDock = dock.side === from && dock.band === band && (band === "top" ? index : index - slot.topCount) < dock.index;
      update({
        [from]: { ...slot, order, topCount: slot.topCount - Number(band === "top"),
          active: slot.active === tool ? order[0] ?? null : slot.active, open: slot.open && order.length > 0 },
        bottomDock: beforeDock ? { ...dock, index: dock.index - 1 } : dock,
        bottomTools: place(state.bottomTools, tool, bottomIndex ?? state.bottomTools.length),
        bottomTab: tool, bottomInRail: false,
        bottomOpen: true, bottomCollapsed: false, zen: false,
      });
      void flushWorkspaceState();
    },
    moveTool: (tool, side, index, band) => {
      const state = get();
      // Drop indices include the panel icon. Tool orders exclude it because it has its own tabs.
      const dock = state.bottomDock;
      const dockItems = railBands(state[dock.side].order, state[dock.side].topCount)[dock.band];
      const dockIndex = Math.min(dock.index, dockItems.length);
      const sameBand = state.bottomInRail && side === dock.side && band === dock.band;
      const insertedBefore = sameBand && index !== undefined && index <= dockIndex;
      if (sameBand && index !== undefined && index > dockIndex) index--;
      if (tool === "bottom-panel") {
        update({
          bottomDock: { side, band: band ?? "bottom", index: index ?? 0 },
          bottomInRail: true, bottomOpen: true, bottomCollapsed: false, zen: false,
        });
        void flushWorkspaceState();
        return;
      }
      const from = sideOf(state, tool);
      if (!from) {
        const slot = state[side];
        const targetBand = band ?? "top";
        const bands = railBands(slot.order, slot.topCount);
        const items = bands[targetBand];
        bands[targetBand] = place(items, tool, index ?? items.length);
        const order = [...bands.top, ...bands.bottom];
        const bottomTools = state.bottomTools.filter(id => id !== tool);
        update({
          [side]: { ...slot, order, topCount: bands.top.length, active: tool, open: true },
          bottomDock: insertedBefore ? { ...dock, index: dockIndex + 1 } : dock,
          bottomTools, bottomTab: activeOf(bottomTools, state.bottomTab),
          bottomOpen: state.bottomOpen && bottomTools.length > 0, zen: false,
        });
        void flushWorkspaceState();
        return;
      }
      const source = railBands(state[from].order, state[from].topCount);
      const targetBand: RailBand = band ?? (source.bottom.includes(tool) ? "bottom" : "top");
      const oldIndex = dockItems.indexOf(tool);
      const removedBefore = oldIndex >= 0 && oldIndex < dockIndex;
      const bottomDock = { ...dock, index: dockIndex + Number(insertedBefore) - Number(removedBefore) };
      const sourceTop = source.top.filter((item) => item !== tool);
      const sourceBottom = source.bottom.filter((item) => item !== tool);
      if (from === side) {
        const top = targetBand === "top" ? place(source.top, tool, index ?? source.top.length) : sourceTop;
        const bottom = targetBand === "bottom" ? place(source.bottom, tool, index ?? source.bottom.length) : sourceBottom;
        const order = [...top, ...bottom];
        if (bottomDock.index === dock.index && sameTools(order, state[side].order) && top.length === source.top.length && sameTools(top, source.top) && sameTools(bottom, source.bottom)) return;
        update({ bottomDock, [side]: { ...state[side], order, topCount: top.length } });
        void flushWorkspaceState();
        return;
      }
      const dest = railBands(state[side].order, state[side].topCount);
      const top = targetBand === "top" ? place(dest.top, tool, index ?? dest.top.length) : dest.top;
      const bottom = targetBand === "bottom" ? place(dest.bottom, tool, index ?? dest.bottom.length) : dest.bottom;
      const sourceOrder = [...sourceTop, ...sourceBottom];
      const limits = side === "left" ? LAYOUT_LIMITS.side : LAYOUT_LIMITS.right;
      update({
        zen: false,
        bottomDock,
        [from]: {
          ...state[from],
          order: sourceOrder,
          topCount: sourceTop.length,
          open: sourceOrder.length > 0 ? state[from].open : false,
          active: state[from].active === tool ? (sourceOrder[0] ?? null) : state[from].active,
        },
        [side]: {
          ...state[side],
          order: [...top, ...bottom],
          topCount: top.length,
          open: true,
          active: tool,
          width: clamp(state[side].width, limits),
        },
      });
      void flushWorkspaceState();
    },
    toggleBottom: (tab) => {
      if (tab && sideOf(get(), tab)) return get().toggleTool(tab);
      const { bottomOpen, bottomTab, bottomCollapsed } = get();
      if (tab && bottomOpen && (bottomTab !== tab || bottomCollapsed)) {
        update({ bottomTab: tab, bottomCollapsed: false, zen: false });
        return;
      }
      if (!bottomOpen) {
        update({ bottomOpen: true, bottomCollapsed: false, bottomTab: tab ?? bottomTab, zen: false });
        return;
      }
      update({ bottomOpen: false, bottomTab: tab ?? bottomTab, zen: false });
    },
    toggleBottomCollapsed: () => {
      update({ bottomCollapsed: !get().bottomCollapsed, zen: false });
    },
    toggleZen: () => set({ zen: !get().zen }),
    toggleRailLabels: () => {
      const railLabels = !get().railLabels;
      set({ railLabels });
      writeState(RAIL_LABELS_KEY, railLabels);
    },
  };
});
