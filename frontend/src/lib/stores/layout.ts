import { migrateSidekick, type SidekickView } from "../sidekick-navigation";
import { create } from "zustand";
import { flushWorkspaceState, readState, writeState } from "../workspace-state";

export type ToolId = EditorToolId | typeof BOTTOM_DEFAULT[number];
export type EditorToolId = "codeGraph" | "projects" | "explorer" | "search" | "pullRequests" | "issues" | "tasks" | "skills" | "history" | "sidekick" | "logs" | "usage" | "models" | "runaway" | "endpointer" | "connect";
export type LogsTab = "completion" | "focus" | "worktree" | "daemon" | "daemonTest" | "sessions" | "usage" | "processes";
export type SideId = "left" | "right";
/** Where an activity-rail icon sits on its side. */
export type RailBand = "top" | "center" | "bottom";
/** Rail buttons that open something outside the side panels. */
export type RailLauncher = "modes" | "scm" | "dashboard" | "shortcuts" | "help" | "settings";
export type RailItem = ToolId | "bottom-panel" | RailLauncher;
export const RAIL_ACTIONS = [] as const;
export type RailAction = typeof RAIL_ACTIONS[number];
export type RailEntry = RailItem | RailAction;
type RailPreferences = { hidden: RailEntry[]; actions: RailAction[] };

function readRailPreferences(): RailPreferences {
  const raw = readState<Partial<RailPreferences>>("railPreferences", {});
  const actions = Array.isArray(raw?.actions) ? raw.actions.filter(id => RAIL_ACTIONS.includes(id)) : [];
  const hidden = Array.isArray(raw?.hidden) ? raw.hidden : [];
  return {
    actions: [...new Set([...actions, ...RAIL_ACTIONS])],
    hidden: hidden.filter(id => isTool(id) || id === "bottom-panel" || isRailLauncher(id) || RAIL_ACTIONS.some(action => action === id)),
  };
}

export type RailDock = { side: SideId; band: RailBand; index: number };

export type SideState = {
  open: boolean;
  width: number;
  active: ToolId | null;
  /** Every tool on this side. The first `topCount` icons sit at the top, the next `centerCount` sit vertically centered, and the rest sit at the bottom. */
  order: ToolId[];
  /** Icons before this index are at the top of the rail. Older layouts omit it and keep every icon at the top. */
  topCount: number;
  /** Icons after `topCount` and before `topCount + centerCount` sit in the vertical center of the rail. */
  centerCount: number;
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
  bottomDock: RailDock;
  modesDock: RailDock;
  scmDock: RailDock;
  dashboardDock: RailDock;
  shortcutsDock: RailDock;
  helpDock: RailDock;
  settingsDock: RailDock;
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
const LEFT_TOP: ToolId[] = ["projects", "explorer", "tasks"];
const LEFT_CENTER: ToolId[] = ["pullRequests", "issues"];
const LEFT_BOTTOM: ToolId[] = ["connect"];
const LEFT_DEFAULT = [...LEFT_TOP, ...LEFT_CENTER, ...LEFT_BOTTOM];
const RIGHT_TOP: ToolId[] = ["search"];
const RIGHT_CENTER: ToolId[] = ["history", "skills", "usage", "sidekick", "models", "runaway"];
const RIGHT_BOTTOM: ToolId[] = ["endpointer", "codeGraph", "logs"];
const RIGHT_DEFAULT = [...RIGHT_TOP, ...RIGHT_CENTER, ...RIGHT_BOTTOM];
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
  pullRequests: "Pull Request",
  issues: "Issues",
  tasks: "Tasks",
  skills: "Skills & Plugins",
  history: "AI History Panel",
  connect: "Connect",
  sidekick: "Sidekick",
  usage: "AI Usage",
  models: "Models",
  runaway: "Runaway Mode",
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
  left: { open: true, width: LAYOUT_LIMITS.side.initial, active: "explorer", order: [...LEFT_DEFAULT], topCount: LEFT_TOP.length, centerCount: LEFT_CENTER.length },
  right: { open: false, width: LAYOUT_LIMITS.right.initial, active: "skills", order: [...RIGHT_DEFAULT], topCount: RIGHT_TOP.length, centerCount: RIGHT_CENTER.length },
  projectsExplorerProjectId: null,
  projectsExplorerWidth: LAYOUT_LIMITS.side.initial,
  projectsExplorerSync: false,
  bottomOpen: false,
  bottomInRail: false,
  bottomDock: { side: "right", band: "bottom", index: 0 },
  modesDock: { side: "right", band: "center", index: RIGHT_CENTER.indexOf("runaway") },
  scmDock: { side: "left", band: "center", index: 0 },
  dashboardDock: { side: "left", band: "top", index: 0 },
  shortcutsDock: { side: "left", band: "bottom", index: LEFT_BOTTOM.length },
  helpDock: { side: "left", band: "bottom", index: LEFT_BOTTOM.length + 1 },
  settingsDock: { side: "left", band: "bottom", index: LEFT_BOTTOM.length + 2 },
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

export function isRailLauncher(value: unknown): value is RailLauncher {
  return value === "modes" || value === "scm" || value === "dashboard" || value === "shortcuts" || value === "help" || value === "settings";
}

export function isToolId(value: unknown): value is ToolId {
  return isTool(value);
}

function readOrder(raw: RawSide | undefined, seen: Set<ToolId>) {
  const value = Array.isArray(raw?.order) ? raw.order : [];
  const top = clampTopCount(raw?.topCount, value.length);
  const center = clampCenterCount(raw?.centerCount, value.length - top);
  const keep = (item: unknown): item is ToolId => {
    if (!isTool(item) || seen.has(item)) return false;
    seen.add(item);
    return true;
  };
  return {
    top: value.slice(0, top).filter(keep),
    center: value.slice(top, top + center).filter(keep),
    bottom: value.slice(top + center).filter(keep),
  };
}

/** Keeps `topCount` inside the order. A missing or bad value means every icon is at the top. */
function clampTopCount(value: unknown, length: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return length;
  return Math.max(0, Math.min(length, Math.round(value)));
}

/** Keeps `centerCount` inside the remaining icons after `topCount`. A missing or bad value means 0 centered icons. */
function clampCenterCount(value: unknown, remaining: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(remaining, Math.round(value)));
}

function sameTools(left: ToolId[], right: ToolId[]) {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/** Each tool lives on one side. Missing tools join their default rail band. */
function assignTools(raw: RawLayout) {
  const seen = new Set<ToolId>();
  const left = readOrder(raw.left, seen);
  const right = readOrder(raw.right, seen);
  const missing = (tool: ToolId) => !seen.has(tool);
  left.top.push(...LEFT_TOP.filter(missing));
  left.center.push(...LEFT_CENTER.filter(missing));
  left.bottom.push(...LEFT_BOTTOM.filter(missing));
  right.top.push(...RIGHT_TOP.filter(missing));
  right.center.push(...RIGHT_CENTER.filter(missing));
  right.bottom.push(...RIGHT_BOTTOM.filter(missing));
  return {
    left: [...left.top, ...left.center, ...left.bottom],
    right: [...right.top, ...right.center, ...right.bottom],
    leftTop: left.top.length,
    rightTop: right.top.length,
    leftCenter: left.center.length,
    rightCenter: right.center.length,
  };
}

function activeOf(order: ToolId[], active: unknown): ToolId | null {
  if (order.length === 0) return null;
  return isTool(active) && order.includes(active) ? active : order[0];
}

type RawSide = { open?: unknown; width?: unknown; active?: unknown; order?: unknown; topCount?: unknown; centerCount?: unknown; withExplorer?: unknown };

/** Older layouts stored `withExplorer` when Projects and Explorer shared a side. That flag is ignored; a side keeps one active tool. */
function sideFrom(raw: RawSide | undefined, fallback: SideState, limits: { min: number; max: number; initial: number }, order: ToolId[], topCount: number, centerCount: number): SideState {
  const clampedTop = clampTopCount(topCount, order.length);
  return {
    open: order.length > 0 && (typeof raw?.open === "boolean" ? raw.open : fallback.open),
    width: clamp(raw?.width, limits),
    active: activeOf(order, raw?.active ?? fallback.active),
    order,
    topCount: clampedTop,
    centerCount: clampCenterCount(centerCount, order.length - clampedTop),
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
  bottomDock?: Partial<RailDock>;
  modesDock?: Partial<RailDock>;
  scmDock?: Partial<RailDock>;
  shortcutsDock?: Partial<RailDock>;
  helpDock?: Partial<RailDock>;
  settingsDock?: Partial<RailDock>;
  dashboardDock?: Partial<RailDock>;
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

/** Plugins moved into the Skills panel. Follow the selection and close the gap its icon leaves beside docked icons. */
function migratePlugins(raw: RawLayout) {
  const holds = (list: unknown, tool: string) => Array.isArray(list) && list.includes(tool);
  for (const side of ["left", "right"] as const) {
    const slot = raw[side];
    if (!slot || !Array.isArray(slot.order)) continue;
    if (slot.active === "plugins" && holds(slot.order, "skills")) slot.active = "skills";
    const pos = slot.order.indexOf("plugins");
    if (pos < 0) continue;
    const boundary = clampTopCount(slot.topCount, slot.order.length);
    const band: RailBand = pos < boundary ? "top" : "bottom";
    const items: unknown[] = band === "top" ? slot.order.slice(0, boundary) : slot.order.slice(boundary);
    const docks = (["modesDock", "scmDock", "shortcutsDock", "helpDock", "settingsDock", "dashboardDock", ...(raw.bottomInRail === true ? ["bottomDock" as const] : [])] as const)
      .flatMap(name => {
        const dock = raw[name];
        return dock && dock.side === side && dock.band === band && typeof dock.index === "number" ? [{ name, dock, index: dock.index }] : [];
      })
      .sort((a, b) => a.index - b.index);
    for (const { name, index } of docks) items.splice(Math.max(0, Math.min(index, items.length)), 0, name);
    const icon = items.indexOf("plugins");
    for (const { name, dock, index } of docks) {
      if (items.indexOf(name) > icon) raw[name] = { ...dock, index: Math.max(0, index - 1) };
    }
  }
  if (raw.bottomTab === "plugins" && holds(raw.bottomTools, "skills")) raw.bottomTab = "skills";
}

function legacyLauncherDock(raw: RawLayout, id: RailLauncher, existingDocks: RailDock[] = []): RailDock | null {
  for (const side of ["left", "right"] as const) {
    const order = raw[side]?.order;
    if (!Array.isArray(order)) continue;
    const pos = order.indexOf(id);
    if (pos < 0) continue;
    const boundary = clampTopCount(raw[side]?.topCount, order.length);
    const band: RailBand = pos < boundary ? "top" : "bottom";
    let before = band === "top"
      ? order.slice(0, pos).filter(isTool).length
      : order.slice(boundary, pos).filter(isTool).length;
    for (const dock of existingDocks) {
      if (dock.side === side && dock.band === band && dock.index <= before) before++;
    }
    return { side, band, index: before };
  }
  return null;
}

function readDock(raw: Partial<RailDock> | undefined, fallback: RailDock): RailDock {
  if (!raw || typeof raw !== "object") return { ...fallback };
  return {
    side: raw.side === "left" ? "left" : raw.side === "right" ? "right" : fallback.side,
    band: raw.band === "top" ? "top" : raw.band === "center" ? "center" : raw.band === "bottom" ? "bottom" : fallback.band,
    index: typeof raw.index === "number" && Number.isFinite(raw.index) ? Math.max(0, Math.trunc(raw.index)) : fallback.index,
  };
}

/** Reads the shared layout. Older files that stored one side and a separate agent panel are mapped onto the two sides. Per-project copies are left in the file and ignored. */
// Keep the existing History dock unless the old Chat panel was in use.
function migrateChatPanel(raw: RawLayout) {
  const sides = [raw.left, raw.right];
  if (!sides.some(side => side?.active === "chat" || (Array.isArray(side?.order) && side.order.includes("chat"))) &&
      raw.bottomTab !== "chat" && !(Array.isArray(raw.bottomTools) && raw.bottomTools.includes("chat"))) return;
  const openChat = sides.find(side => side?.open && side.active === "chat");
  const bottomChat = raw.bottomOpen && !raw.bottomCollapsed && raw.bottomTab === "chat";
  const bottom = Array.isArray(raw.bottomTools) ? raw.bottomTools : [];
  const hasHistory = bottom.includes("history") || sides.some(side => Array.isArray(side?.order) && side.order.includes("history"));
  const replace = (value: unknown) => value === "chat" ? "history" : value;
  const dropHistory = (value: unknown) => value === "history" ? null : value;
  for (const side of sides) {
    if (!side) continue;
    const useChat = side === openChat || (!hasHistory && !openChat && !bottomChat);
    if (Array.isArray(side.order)) {
      if (useChat) side.order = side.order.map(replace);
      else if (openChat || bottomChat) side.order = side.order.map(dropHistory);
    }
    side.active = replace(side.active);
  }
  if (bottomChat || (!hasHistory && !openChat)) raw.bottomTools = bottom.map(replace);
  else if (openChat) raw.bottomTools = bottom.map(dropHistory);
  raw.bottomTab = replace(raw.bottomTab);
}

export function savedLayout(): LayoutState {
  const raw: RawLayout = migrateSidekick(readState<RawLayout | null>(KEY, null) ?? {});
  migrateChatPanel(raw);
  migratePlugins(raw);
  const migratedModesDock = raw.modesDock ? null : legacyLauncherDock(raw, "modes");
  if (raw.left === undefined && raw.right === undefined) {
    raw.left = { open: raw.sideOpen, width: raw.sideWidth, active: isTool(raw.sideView) ? raw.sideView : DEFAULTS.left.active };
    raw.right = { open: raw.agentOpen, width: raw.agentWidth };
  }
  const logsTab = migrateLogs(raw);
  for (const side of [raw.left, raw.right]) {
    if (side?.active === "acpx" || side?.active === "paseo") side.active = "logs";
  }
  if (raw.bottomTab === "acpx" || raw.bottomTab === "paseo") raw.bottomTab = "logs";
  const orders = assignTools(raw);
  // Older layouts only saved extra bottom tabs. Restore built-ins unless explicitly moved.
  const saved = Array.isArray(raw.bottomTools) ? raw.bottomTools.filter(isTool) : [];
  const missing = BOTTOM_DEFAULT.filter(id => !orders.left.includes(id) && !orders.right.includes(id) && !saved.includes(id));
  const bottomTools = [...new Set([...missing, ...saved])];
  for (const side of ["left", "right"] as const) {
    const topKey = side === "left" ? "leftTop" : "rightTop";
    const centerKey = side === "left" ? "leftCenter" : "rightCenter";
    const remaining = (id: ToolId) => !bottomTools.includes(id);
    const topEnd = orders[topKey];
    const centerEnd = topEnd + orders[centerKey];
    orders[topKey] = orders[side].slice(0, topEnd).filter(remaining).length;
    orders[centerKey] = orders[side].slice(topEnd, centerEnd).filter(remaining).length;
    orders[side] = orders[side].filter(remaining);
  }
  const bottomInRail = raw.bottomInRail === true;
  const dashboardDock = readDock(raw.dashboardDock, DEFAULTS.dashboardDock);
  const withDashboard = (dock: RailDock) =>
    !raw.dashboardDock && dock.side === DEFAULTS.dashboardDock.side && dock.band === DEFAULTS.dashboardDock.band
      ? { ...dock, index: dock.index + 1 }
      : dock;
  const savedBottomDock = readDock(raw.bottomDock, DEFAULTS.bottomDock);
  const bottomDock = bottomInRail ? withDashboard(savedBottomDock) : savedBottomDock;
  const savedModesDock = readDock(raw.modesDock ?? migratedModesDock ?? undefined, DEFAULTS.modesDock);
  const modesDock = withDashboard(savedModesDock);
  const existingForScm = [...(bottomInRail ? [savedBottomDock] : []), ...(raw.modesDock ? [savedModesDock] : []), ...(raw.dashboardDock ? [dashboardDock] : [])];
  const savedScmDock = raw.scmDock ?? legacyLauncherDock(raw, "scm", existingForScm);
  const scmDock = withDashboard(readDock(savedScmDock ?? undefined, DEFAULTS.scmDock));
  const rawPrefs = readState<Partial<RailPreferences>>("railPreferences", {});
  const legacyActions: unknown[] = Array.isArray(rawPrefs?.actions) ? rawPrefs.actions : [];
  const legacyActionOrder = (["shortcuts", "help", "settings"] as const)
    .slice()
    .sort((a, b) => {
      const ai = legacyActions.indexOf(a);
      const bi = legacyActions.indexOf(b);
      if (ai >= 0 && bi >= 0) return ai - bi;
      return 0;
    });
  const leftBottomBase = orders.left.length - orders.leftTop - orders.leftCenter
    + Number(modesDock.side === "left" && modesDock.band === "bottom")
    + Number(scmDock.side === "left" && scmDock.band === "bottom")
    + Number(dashboardDock.side === "left" && dashboardDock.band === "bottom")
    + Number(bottomInRail && bottomDock.side === "left" && bottomDock.band === "bottom");
  const shortcutsDock = raw.shortcutsDock
    ? withDashboard(readDock(raw.shortcutsDock, DEFAULTS.shortcutsDock))
    : { side: "left" as const, band: "bottom" as const, index: leftBottomBase + legacyActionOrder.indexOf("shortcuts") };
  const helpDock = raw.helpDock
    ? withDashboard(readDock(raw.helpDock, DEFAULTS.helpDock))
    : { side: "left" as const, band: "bottom" as const, index: leftBottomBase + legacyActionOrder.indexOf("help") };
  const settingsFallbackIndex = raw.shortcutsDock || raw.helpDock
    ? leftBottomBase
      + Number(shortcutsDock.side === "left" && shortcutsDock.band === "bottom")
      + Number(helpDock.side === "left" && helpDock.band === "bottom")
    : leftBottomBase + legacyActionOrder.indexOf("settings");
  const settingsDock = raw.settingsDock
    ? withDashboard(readDock(raw.settingsDock, DEFAULTS.settingsDock))
    : { side: "left" as const, band: "bottom" as const, index: settingsFallbackIndex };
  return {
    sidekickView: raw.sidekickView,
    logsTab,
    left: sideFrom(raw.left, DEFAULTS.left, LAYOUT_LIMITS.side, orders.left, orders.leftTop, orders.leftCenter),
    right: sideFrom(raw.right, DEFAULTS.right, LAYOUT_LIMITS.right, orders.right, orders.rightTop, orders.rightCenter),
    projectsExplorerProjectId: typeof raw.projectsExplorerProjectId === "string" && raw.projectsExplorerProjectId.trim() ? raw.projectsExplorerProjectId : null,
    projectsExplorerWidth: clamp(raw.projectsExplorerWidth, LAYOUT_LIMITS.side),
    projectsExplorerSync: typeof raw.projectsExplorerSync === "boolean" ? raw.projectsExplorerSync : DEFAULTS.projectsExplorerSync,
    bottomOpen: typeof raw.bottomOpen === "boolean" ? raw.bottomOpen : DEFAULTS.bottomOpen,
    bottomInRail,
    bottomDock,
    modesDock,
    scmDock,
    dashboardDock,
    shortcutsDock,
    helpDock,
    settingsDock,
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
  resetRailOrder: () => void;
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
    modesDock: state.modesDock,
    scmDock: state.scmDock,
    dashboardDock: state.dashboardDock,
    shortcutsDock: state.shortcutsDock,
    helpDock: state.helpDock,
    settingsDock: state.settingsDock,
    bottomCollapsed: state.bottomCollapsed,
    bottomHeight: state.bottomHeight,
    bottomTab: state.bottomTab,
    bottomTools: state.bottomTools,
    terminalTabsWidth: state.terminalTabsWidth,
  });
}

function railBands(order: ToolId[], topCount: number, centerCount = 0) {
  const top = clampTopCount(topCount, order.length);
  const center = clampCenterCount(centerCount, order.length - top);
  return {
    top: order.slice(0, top),
    center: order.slice(top, top + center),
    bottom: order.slice(top + center),
  };
}

export function railBandItems(
  state: Pick<LayoutState, "left" | "right" | "bottomInRail" | "bottomDock" | "modesDock" | "scmDock" | "dashboardDock" | "shortcutsDock" | "helpDock" | "settingsDock">,
  side: SideId,
  band: RailBand,
): RailItem[] {
  const bands = railBands(state[side].order, state[side].topCount, state[side].centerCount);
  const items: RailItem[] = [...bands[band]];
  const docked: { item: "bottom-panel" | RailLauncher; index: number }[] = [];
  if (state.modesDock.side === side && state.modesDock.band === band) {
    docked.push({ item: "modes", index: state.modesDock.index });
  }
  if (state.scmDock.side === side && state.scmDock.band === band) {
    docked.push({ item: "scm", index: state.scmDock.index });
  }
  if (state.dashboardDock.side === side && state.dashboardDock.band === band) {
    docked.push({ item: "dashboard", index: state.dashboardDock.index });
  }
  if (state.shortcutsDock.side === side && state.shortcutsDock.band === band) {
    docked.push({ item: "shortcuts", index: state.shortcutsDock.index });
  }
  if (state.helpDock.side === side && state.helpDock.band === band) {
    docked.push({ item: "help", index: state.helpDock.index });
  }
  if (state.settingsDock.side === side && state.settingsDock.band === band) {
    docked.push({ item: "settings", index: state.settingsDock.index });
  }
  if (state.bottomInRail && state.bottomDock.side === side && state.bottomDock.band === band) {
    docked.push({ item: "bottom-panel", index: state.bottomDock.index });
  }
  docked.sort((a, b) => a.index - b.index);
  for (const entry of docked) {
    items.splice(Math.max(0, Math.min(entry.index, items.length)), 0, entry.item);
  }
  return items;
}

function sameDock(left: RailDock, right: RailDock) {
  return left.side === right.side && left.band === right.band && left.index === right.index;
}

function findDocked(bands: Record<SideId, Record<RailBand, RailItem[]>>, item: "bottom-panel" | RailLauncher): RailDock | null {
  for (const side of ["left", "right"] as const) {
    for (const band of ["top", "center", "bottom"] as const) {
      const index = bands[side][band].indexOf(item);
      if (index >= 0) return { side, band, index };
    }
  }
  return null;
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
    resetRailOrder: () => {
      const state = get();
      const resetSide = (side: SideId): SideState => {
        const defaults = DEFAULTS[side];
        const { active, open, width } = state[side];
        return {
          ...defaults, order: [...defaults.order], open, width,
          active: active && defaults.order.includes(active) ? active : defaults.active,
        };
      };
      update({
        left: resetSide("left"),
        right: resetSide("right"),
        dashboardDock: DEFAULTS.dashboardDock,
        scmDock: DEFAULTS.scmDock,
        modesDock: DEFAULTS.modesDock,
        shortcutsDock: DEFAULTS.shortcutsDock,
        helpDock: DEFAULTS.helpDock,
        settingsDock: DEFAULTS.settingsDock,
        bottomDock: DEFAULTS.bottomDock,
        bottomInRail: DEFAULTS.bottomInRail,
        bottomTools: [...DEFAULTS.bottomTools],
        bottomTab: activeOf(DEFAULTS.bottomTools, state.bottomTab),
      });
      void flushWorkspaceState();
    },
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
      const centerCount = clampCenterCount(slot.centerCount, slot.order.length - slot.topCount);
      const band: RailBand = index < slot.topCount ? "top" : index < slot.topCount + centerCount ? "center" : "bottom";
      const visual = railBandItems(state, from, band);
      const visualPos = visual.indexOf(tool);
      const adjustDock = (dock: RailDock) =>
        dock.side === from && dock.band === band && visualPos >= 0 && visualPos < dock.index
          ? { ...dock, index: dock.index - 1 }
          : dock;
      update({
        [from]: { ...slot, order, topCount: slot.topCount - Number(band === "top"), centerCount: centerCount - Number(band === "center"),
          active: slot.active === tool ? order[0] ?? null : slot.active, open: slot.open && order.length > 0 },
        bottomDock: adjustDock(state.bottomDock),
        modesDock: adjustDock(state.modesDock),
        scmDock: adjustDock(state.scmDock),
        dashboardDock: adjustDock(state.dashboardDock),
        shortcutsDock: adjustDock(state.shortcutsDock),
        helpDock: adjustDock(state.helpDock),
        settingsDock: adjustDock(state.settingsDock),
        bottomTools: place(state.bottomTools, tool, bottomIndex ?? state.bottomTools.length),
        bottomTab: tool, bottomInRail: false,
        bottomOpen: true, bottomCollapsed: false, zen: false,
      });
      void flushWorkspaceState();
    },
    moveTool: (tool, side, index, band) => {
      const state = get();
      const bands: Record<SideId, Record<RailBand, RailItem[]>> = {
        left: {
          top: railBandItems(state, "left", "top"),
          center: railBandItems(state, "left", "center"),
          bottom: railBandItems(state, "left", "bottom"),
        },
        right: {
          top: railBandItems(state, "right", "top"),
          center: railBandItems(state, "right", "center"),
          bottom: railBandItems(state, "right", "bottom"),
        },
      };
      let fromSide: SideId | null = null;
      let fromBand: RailBand | null = null;
      for (const s of ["left", "right"] as const) {
        for (const b of ["top", "center", "bottom"] as const) {
          if (bands[s][b].includes(tool)) {
            fromSide = s;
            fromBand = b;
          }
        }
      }
      const targetBand: RailBand = band ?? fromBand ?? (tool === "bottom-panel" ? "bottom" : "top");
      if (fromSide === side && fromBand === targetBand) {
        bands[side][targetBand] = place(bands[side][targetBand], tool, index ?? bands[side][targetBand].length);
      } else {
        if (fromSide && fromBand) {
          bands[fromSide][fromBand] = bands[fromSide][fromBand].filter((item) => item !== tool);
        }
        const dest = bands[side][targetBand];
        const at = Math.max(0, Math.min(index ?? dest.length, dest.length));
        dest.splice(at, 0, tool);
      }
      const bottomDock = findDocked(bands, "bottom-panel") ?? state.bottomDock;
      const modesDock = findDocked(bands, "modes") ?? state.modesDock;
      const scmDock = findDocked(bands, "scm") ?? state.scmDock;
      const dashboardDock = findDocked(bands, "dashboard") ?? state.dashboardDock;
      const shortcutsDock = findDocked(bands, "shortcuts") ?? state.shortcutsDock;
      const helpDock = findDocked(bands, "help") ?? state.helpDock;
      const settingsDock = findDocked(bands, "settings") ?? state.settingsDock;
      if (tool === "bottom-panel") {
        update({
          bottomDock,
          modesDock,
          scmDock,
          dashboardDock,
          shortcutsDock,
          helpDock,
          settingsDock,
          bottomInRail: true,
          bottomOpen: true,
          bottomCollapsed: false,
          zen: false,
        });
        void flushWorkspaceState();
        return;
      }
      if (isRailLauncher(tool)) {
        if (
          sameDock(modesDock, state.modesDock)
          && sameDock(scmDock, state.scmDock)
          && sameDock(dashboardDock, state.dashboardDock)
          && sameDock(shortcutsDock, state.shortcutsDock)
          && sameDock(helpDock, state.helpDock)
          && sameDock(settingsDock, state.settingsDock)
          && sameDock(bottomDock, state.bottomDock)
        ) return;
        update({ modesDock, scmDock, dashboardDock, shortcutsDock, helpDock, settingsDock, bottomDock });
        void flushWorkspaceState();
        return;
      }
      const sideOrder = (s: SideId) => {
        const top = bands[s].top.filter(isTool);
        const center = bands[s].center.filter(isTool);
        const bottom = bands[s].bottom.filter(isTool);
        return { order: [...top, ...center, ...bottom], topCount: top.length, centerCount: center.length };
      };
      const nextDest = sideOrder(side);
      if (!fromSide) {
        const bottomTools = state.bottomTools.filter(id => id !== tool);
        update({
          [side]: { ...state[side], ...nextDest, active: tool, open: true },
          bottomDock,
          modesDock,
          scmDock,
          dashboardDock,
          shortcutsDock,
          helpDock,
          settingsDock,
          bottomTools,
          bottomTab: activeOf(bottomTools, state.bottomTab),
          bottomOpen: state.bottomOpen && bottomTools.length > 0,
          zen: false,
        });
        void flushWorkspaceState();
        return;
      }
      if (fromSide === side) {
        if (
          sameDock(bottomDock, state.bottomDock)
          && sameDock(modesDock, state.modesDock)
          && sameDock(scmDock, state.scmDock)
          && sameDock(dashboardDock, state.dashboardDock)
          && sameDock(shortcutsDock, state.shortcutsDock)
          && sameDock(helpDock, state.helpDock)
          && sameDock(settingsDock, state.settingsDock)
          && sameTools(nextDest.order, state[side].order)
          && nextDest.topCount === state[side].topCount
          && nextDest.centerCount === state[side].centerCount
        ) return;
        update({ bottomDock, modesDock, scmDock, dashboardDock, shortcutsDock, helpDock, settingsDock, [side]: { ...state[side], ...nextDest } });
        void flushWorkspaceState();
        return;
      }
      const nextSource = sideOrder(fromSide);
      const limits = side === "left" ? LAYOUT_LIMITS.side : LAYOUT_LIMITS.right;
      update({
        zen: false,
        bottomDock,
        modesDock,
        scmDock,
        dashboardDock,
        shortcutsDock,
        helpDock,
        settingsDock,
        [fromSide]: {
          ...state[fromSide],
          ...nextSource,
          open: nextSource.order.length > 0 ? state[fromSide].open : false,
          active: state[fromSide].active === tool ? (nextSource.order[0] ?? null) : state[fromSide].active,
        },
        [side]: {
          ...state[side],
          ...nextDest,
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
