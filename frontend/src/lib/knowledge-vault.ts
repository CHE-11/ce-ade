import { openGraphInLayout } from "./knowledge-layout";
import type { Layout, Pane } from "./chat-panes";
import { slashPath } from "./knowledge-wiki";

export const VAULT_DIR = ".ce-ade-vault";
export const VAULT_SETTINGS = VAULT_DIR + "/settings.json";
export const VAULT_WORKSPACE = VAULT_DIR + "/workspace.json";
export const VAULT_RULES_DIR = VAULT_DIR + "/rules";
export const VAULT_SKILLS_DIR = VAULT_DIR + "/skills";
/** The first Knowledge chat of each provider. Later chats add an ID to it. All are hidden from coding chat lists. */
export const KNOWLEDGE_AGENT_SESSION = "knowledge-vault";

/** Whether a chat belongs to the Knowledge workspace. Keep in step with `vault::is_session` in Rust. */
export function isKnowledgeSession(name: string) {
  return name === KNOWLEDGE_AGENT_SESSION || name.startsWith(KNOWLEDGE_AGENT_SESSION + "-");
}

export type KnowledgeView = "source" | "preview" | "live" | "split";
export type KnowledgePanelView = "files" | "search" | "tags" | "dataview" | "bases" | "broken" | "orphans" | "trash" | "recovery" | "chat";
export type KnowledgeRailAction = "commands" | "graph";
export type KnowledgeRailItem = KnowledgePanelView | KnowledgeRailAction;
export type KnowledgeRailSide = "left" | "right";
export type KnowledgeRailBand = "top" | "bottom";
export type KnowledgeLeftView = KnowledgePanelView | "vault";
export type KnowledgeRightView = "backlinks" | "outline" | "outgoing" | "properties" | "history";
export type KnowledgeAutoSave = "off" | "afterDelay" | "onFocusChange";

export const DEFAULT_KNOWLEDGE_LEFT_TOP: readonly KnowledgeRailItem[] = [
  "files",
  "tags",
  "graph",
  "dataview",
  "bases",
  "commands",
];
export const DEFAULT_KNOWLEDGE_LEFT_BOTTOM: readonly KnowledgeRailItem[] = [];
export const DEFAULT_KNOWLEDGE_RIGHT_TOP: readonly KnowledgeRailItem[] = ["search", "chat"];
export const DEFAULT_KNOWLEDGE_RIGHT_BOTTOM: readonly KnowledgeRailItem[] = ["broken", "orphans", "trash", "recovery"];
export const KNOWLEDGE_RAIL_VERSION = 3;

export const KNOWLEDGE_PANEL_VIEWS: readonly KnowledgePanelView[] = [
  "files",
  "search",
  "tags",
  "dataview",
  "bases",
  "broken",
  "orphans",
  "trash",
  "recovery",
  "chat",
];

export const KNOWLEDGE_RAIL_ITEMS: readonly KnowledgeRailItem[] = [
  ...DEFAULT_KNOWLEDGE_LEFT_TOP,
  ...DEFAULT_KNOWLEDGE_LEFT_BOTTOM,
  ...DEFAULT_KNOWLEDGE_RIGHT_TOP,
  ...DEFAULT_KNOWLEDGE_RIGHT_BOTTOM,
];

export type KnowledgeRailSlot = {
  open: boolean;
  active: KnowledgePanelView | null;
  order: KnowledgeRailItem[];
  topCount: number;
};

export type KnowledgeRailState = {
  left: KnowledgeRailSlot;
  right: KnowledgeRailSlot;
};

export type VaultSettings = {
  version: 1;
  defaultView: KnowledgeView;
  newNoteFolder: string;
  hideHiddenFiles: boolean;
  hiddenFileGlobs: string;
  attachmentFolder: string;
  showBacklinks: boolean;
  readableLineLength: boolean;
  showFrontmatter: boolean;
  createMissingNotes: boolean;
  openLinksInNewPane: boolean;
  externalLinkTarget: "default" | "modal";
  showUnresolvedLinks: boolean;
  foldHeadings: boolean;
  fontSize: number;
  editorFontSize: number;
  wordWrap: boolean;
  showLineNumbers: boolean;
  minimap: boolean;
  tabSize: number;
  insertSpaces: boolean;
  autoSave: KnowledgeAutoSave;
  autoSaveDelay: number;
  templatesFolder: string;
  trashFolder: string;
  showProperties: boolean;
  showAliases: boolean;
  hoverPreview: boolean;
  useTrash: boolean;
  recoveryLimit: number;
  /** Provider for writing in a note. Empty uses the chat's provider and model. */
  inlineAgent: string;
  inlineModel: string;
  /** Suggests text while typing in Source view. */
  ghostText: boolean;
  /** Characters of the open note that one request may include. */
  contextLimit: number;
};

export type VaultWorkspace = {
  version: 1;
  sidebar: number;
  rightWidth: number;
  leftOpen: boolean;
  rightOpen: boolean;
  leftView: KnowledgeLeftView;
  rightView: KnowledgeRightView;
  railVersion: number;
  leftOrder: KnowledgeRailItem[];
  leftTopCount: number;
  rightOrder: KnowledgeRailItem[];
  rightTopCount: number;
  rightPanelOpen: boolean;
  rightPanelView: KnowledgePanelView | null;
  rightPanelWidth: number;
  focusedPane: string;
  layout: Layout;
  views: Record<string, KnowledgeView>;
  chatOpen: boolean;
  chatWidth: number;
  chatAgent: string;
  chatModel: string;
  chatSession: string;
};

export const DEFAULT_VAULT_SETTINGS: VaultSettings = {
  version: 1,
  defaultView: "live",
  newNoteFolder: "",
  hideHiddenFiles: true,
  hiddenFileGlobs: ".trash\n.obsidian",
  attachmentFolder: "attachments",
  showBacklinks: true,
  readableLineLength: true,
  showFrontmatter: false,
  createMissingNotes: true,
  openLinksInNewPane: false,
  externalLinkTarget: "default",
  showUnresolvedLinks: true,
  foldHeadings: true,
  fontSize: 14,
  editorFontSize: 11,
  wordWrap: true,
  showLineNumbers: true,
  minimap: false,
  tabSize: 2,
  insertSpaces: true,
  autoSave: "afterDelay",
  autoSaveDelay: 1000,
  templatesFolder: "Templates",
  trashFolder: ".ce-ade-vault/trash",
  showProperties: true,
  showAliases: true,
  hoverPreview: true,
  useTrash: true,
  recoveryLimit: 20,
  inlineAgent: "",
  inlineModel: "",
  ghostText: false,
  contextLimit: 12000,
};

export function emptyPane(id = "knowledge-pane"): Pane {
  return { kind: "pane", id, tabs: [], active: "" };
}

export const DEFAULT_VAULT_WORKSPACE: VaultWorkspace = {
  version: 1,
  sidebar: 252,
  rightWidth: 240,
  leftOpen: true,
  rightOpen: true,
  leftView: "files",
  rightView: "backlinks",
  railVersion: KNOWLEDGE_RAIL_VERSION,
  leftOrder: [...DEFAULT_KNOWLEDGE_LEFT_TOP, ...DEFAULT_KNOWLEDGE_LEFT_BOTTOM],
  leftTopCount: DEFAULT_KNOWLEDGE_LEFT_TOP.length,
  rightOrder: [...DEFAULT_KNOWLEDGE_RIGHT_TOP, ...DEFAULT_KNOWLEDGE_RIGHT_BOTTOM],
  rightTopCount: DEFAULT_KNOWLEDGE_RIGHT_TOP.length,
  rightPanelOpen: true,
  rightPanelView: "chat",
  rightPanelWidth: 340,
  focusedPane: "knowledge-pane",
  layout: emptyPane(),
  views: {},
  chatOpen: true,
  chatWidth: 340,
  chatAgent: "",
  chatModel: "",
  chatSession: KNOWLEDGE_AGENT_SESSION,
};

function asRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function asString(value: unknown, fallback: string) {
  return typeof value === "string" ? value : fallback;
}

function asBool(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback;
}

function asNumber(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function asView(value: unknown, fallback: KnowledgeView): KnowledgeView {
  return value === "source" || value === "preview" || value === "live" || value === "split" ? value : fallback;
}

function asAutoSave(value: unknown, fallback: KnowledgeAutoSave): KnowledgeAutoSave {
  return value === "off" || value === "afterDelay" || value === "onFocusChange" ? value : fallback;
}

export function isKnowledgePanelView(value: unknown): value is KnowledgePanelView {
  return typeof value === "string" && KNOWLEDGE_PANEL_VIEWS.includes(value as KnowledgePanelView);
}

export function isKnowledgeRailItem(value: unknown): value is KnowledgeRailItem {
  return typeof value === "string" && KNOWLEDGE_RAIL_ITEMS.includes(value as KnowledgeRailItem);
}

function clampTopCount(value: unknown, length: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return length;
  return Math.max(0, Math.min(length, Math.round(value)));
}

export function knowledgeRailBands(order: readonly KnowledgeRailItem[], topCount: number) {
  const count = clampTopCount(topCount, order.length);
  return {
    top: order.slice(0, count),
    bottom: order.slice(count),
  };
}

export function knowledgeSidePanels(order: readonly KnowledgeRailItem[]): KnowledgePanelView[] {
  return order.filter(isKnowledgePanelView);
}

export function knowledgeSideOf(rails: KnowledgeRailState, item: KnowledgeRailItem): KnowledgeRailSide | null {
  if (rails.left.order.includes(item)) return "left";
  if (rails.right.order.includes(item)) return "right";
  return null;
}

export function otherKnowledgeSide(side: KnowledgeRailSide): KnowledgeRailSide {
  return side === "left" ? "right" : "left";
}

function placeRailItem(order: readonly KnowledgeRailItem[], item: KnowledgeRailItem, index: number): KnowledgeRailItem[] {
  const from = order.indexOf(item);
  const next = order.filter(entry => entry !== item);
  const at = from >= 0 && from < index ? index - 1 : index;
  next.splice(Math.max(0, Math.min(at, next.length)), 0, item);
  return next;
}

function activePanelFor(order: readonly KnowledgeRailItem[], preferred: unknown): KnowledgePanelView | null {
  const panels = knowledgeSidePanels(order);
  if (!panels.length) return null;
  return isKnowledgePanelView(preferred) && panels.includes(preferred) ? preferred : panels[0];
}

function readRailOrder(rawOrder: unknown, rawTopCount: unknown, fallback: readonly KnowledgeRailItem[], fallbackTop: number) {
  const source = Array.isArray(rawOrder) ? rawOrder : fallback;
  const boundary = clampTopCount(Array.isArray(rawOrder) ? rawTopCount : fallbackTop, source.length);
  const order: KnowledgeRailItem[] = [];
  let topCount = 0;
  for (const [index, entry] of source.entries()) {
    if (!isKnowledgeRailItem(entry) || order.includes(entry)) continue;
    order.push(entry);
    if (index < boundary) topCount += 1;
  }
  return { order, topCount };
}

function assignKnowledgeRailItems(
  leftOrder: readonly KnowledgeRailItem[],
  rightOrder: readonly KnowledgeRailItem[],
  leftTop: number,
  rightTop: number,
) {
  const seen = new Set<KnowledgeRailItem>();
  const left: KnowledgeRailItem[] = [];
  const right: KnowledgeRailItem[] = [];
  let leftTopKept = 0;
  let rightTopKept = 0;
  for (const [index, item] of leftOrder.entries()) {
    if (seen.has(item)) continue;
    seen.add(item);
    left.push(item);
    if (index < leftTop) leftTopKept += 1;
  }
  for (const [index, item] of rightOrder.entries()) {
    if (seen.has(item)) continue;
    seen.add(item);
    right.push(item);
    if (index < rightTop) rightTopKept += 1;
  }
  const extraLeftTop: KnowledgeRailItem[] = [];
  const extraRightTop: KnowledgeRailItem[] = [];
  for (const item of KNOWLEDGE_RAIL_ITEMS) {
    if (seen.has(item)) continue;
    if (DEFAULT_KNOWLEDGE_LEFT_BOTTOM.includes(item)) left.push(item);
    else if (DEFAULT_KNOWLEDGE_LEFT_TOP.includes(item)) extraLeftTop.push(item);
    else if (DEFAULT_KNOWLEDGE_RIGHT_BOTTOM.includes(item)) right.push(item);
    else extraRightTop.push(item);
  }
  const lt = clampTopCount(leftTopKept, left.length);
  const rt = clampTopCount(rightTopKept, right.length);
  return {
    leftOrder: [...left.slice(0, lt), ...extraLeftTop, ...left.slice(lt)],
    leftTopCount: lt + extraLeftTop.length,
    rightOrder: [...right.slice(0, rt), ...extraRightTop, ...right.slice(rt)],
    rightTopCount: rt + extraRightTop.length,
  };
}

export function moveKnowledgeRailItem(
  rails: KnowledgeRailState,
  item: KnowledgeRailItem,
  side: KnowledgeRailSide,
  index?: number,
  band?: KnowledgeRailBand,
): KnowledgeRailState {
  const bands: Record<KnowledgeRailSide, Record<KnowledgeRailBand, KnowledgeRailItem[]>> = {
    left: knowledgeRailBands(rails.left.order, rails.left.topCount),
    right: knowledgeRailBands(rails.right.order, rails.right.topCount),
  };
  let fromSide: KnowledgeRailSide | null = null;
  let fromBand: KnowledgeRailBand | null = null;
  for (const s of ["left", "right"] as const) {
    for (const b of ["top", "bottom"] as const) {
      if (bands[s][b].includes(item)) {
        fromSide = s;
        fromBand = b;
      }
    }
  }
  const targetBand: KnowledgeRailBand = band ?? fromBand ?? "top";
  if (fromSide === side && fromBand === targetBand) {
    bands[side][targetBand] = placeRailItem(bands[side][targetBand], item, index ?? bands[side][targetBand].length);
  } else {
    if (fromSide && fromBand) {
      bands[fromSide][fromBand] = bands[fromSide][fromBand].filter(entry => entry !== item);
    }
    const dest = bands[side][targetBand];
    const at = Math.max(0, Math.min(index ?? dest.length, dest.length));
    dest.splice(at, 0, item);
  }
  const nextLeftOrder = [...bands.left.top, ...bands.left.bottom];
  const nextRightOrder = [...bands.right.top, ...bands.right.bottom];
  const nextLeft: KnowledgeRailSlot = {
    ...rails.left,
    order: nextLeftOrder,
    topCount: bands.left.top.length,
  };
  const nextRight: KnowledgeRailSlot = {
    ...rails.right,
    order: nextRightOrder,
    topCount: bands.right.top.length,
  };
  if (fromSide && fromSide !== side && isKnowledgePanelView(item)) {
    const source = fromSide === "left" ? nextLeft : nextRight;
    const dest = side === "left" ? nextLeft : nextRight;
    const sourcePanels = knowledgeSidePanels(source.order);
    source.active = source.active === item ? (sourcePanels[0] ?? null) : activePanelFor(source.order, source.active);
    if (!sourcePanels.length) source.open = false;
    dest.active = item;
    dest.open = true;
  } else {
    nextLeft.active = activePanelFor(nextLeft.order, nextLeft.active);
    nextRight.active = activePanelFor(nextRight.order, nextRight.active);
    if (!nextLeft.active) nextLeft.open = false;
    if (!nextRight.active) nextRight.open = false;
  }
  return { left: nextLeft, right: nextRight };
}

export function toggleKnowledgeRailPanel(rails: KnowledgeRailState, view: KnowledgePanelView): KnowledgeRailState {
  const side = knowledgeSideOf(rails, view);
  if (!side) return rails;
  const slot = rails[side];
  if (slot.open && slot.active === view) {
    return { ...rails, [side]: { ...slot, open: false } };
  }
  return { ...rails, [side]: { ...slot, open: true, active: view } };
}

export function openKnowledgeRailPanel(rails: KnowledgeRailState, view: KnowledgePanelView): KnowledgeRailState {
  const side = knowledgeSideOf(rails, view);
  if (!side) return rails;
  const slot = rails[side];
  if (slot.open && slot.active === view) return rails;
  return { ...rails, [side]: { ...slot, open: true, active: view } };
}

export function closeKnowledgeRailSide(rails: KnowledgeRailState, side: KnowledgeRailSide): KnowledgeRailState {
  const slot = rails[side];
  if (!slot.open) return rails;
  return { ...rails, [side]: { ...slot, open: false } };
}

function asLeft(value: unknown): KnowledgeLeftView {
  return value === "vault" || isKnowledgePanelView(value) ? value : "files";
}

function asRight(value: unknown): KnowledgeRightView {
  return value === "outline" || value === "outgoing" || value === "backlinks" || value === "properties" || value === "history" ? value : "backlinks";
}

export function parseVaultSettings(raw: unknown): VaultSettings {
  const data = asRecord(raw) ?? {};
  return {
    version: 1,
    defaultView: asView(data.defaultView, DEFAULT_VAULT_SETTINGS.defaultView),
    hideHiddenFiles: asBool(data.hideHiddenFiles, DEFAULT_VAULT_SETTINGS.hideHiddenFiles),
    hiddenFileGlobs: asString(data.hiddenFileGlobs, DEFAULT_VAULT_SETTINGS.hiddenFileGlobs),
    newNoteFolder: slashPath(asString(data.newNoteFolder, DEFAULT_VAULT_SETTINGS.newNoteFolder)).replace(/^\/+|\/+$/g, ""),
    attachmentFolder: slashPath(asString(data.attachmentFolder, DEFAULT_VAULT_SETTINGS.attachmentFolder)).replace(/^\/+|\/+$/g, "") || "attachments",
    showBacklinks: asBool(data.showBacklinks, DEFAULT_VAULT_SETTINGS.showBacklinks),
    readableLineLength: asBool(data.readableLineLength, DEFAULT_VAULT_SETTINGS.readableLineLength),
    showFrontmatter: asBool(data.showFrontmatter, DEFAULT_VAULT_SETTINGS.showFrontmatter),
    createMissingNotes: asBool(data.createMissingNotes, DEFAULT_VAULT_SETTINGS.createMissingNotes),
    openLinksInNewPane: asBool(data.openLinksInNewPane, DEFAULT_VAULT_SETTINGS.openLinksInNewPane),
    externalLinkTarget: data.externalLinkTarget === "modal" ? "modal" : DEFAULT_VAULT_SETTINGS.externalLinkTarget,
    showUnresolvedLinks: asBool(data.showUnresolvedLinks, DEFAULT_VAULT_SETTINGS.showUnresolvedLinks),
    foldHeadings: asBool(data.foldHeadings, DEFAULT_VAULT_SETTINGS.foldHeadings),
    fontSize: asNumber(data.fontSize, DEFAULT_VAULT_SETTINGS.fontSize, 10, 32),
    editorFontSize: asNumber(data.editorFontSize, DEFAULT_VAULT_SETTINGS.editorFontSize, 8, 32),
    wordWrap: asBool(data.wordWrap, DEFAULT_VAULT_SETTINGS.wordWrap),
    showLineNumbers: asBool(data.showLineNumbers, DEFAULT_VAULT_SETTINGS.showLineNumbers),
    minimap: asBool(data.minimap, DEFAULT_VAULT_SETTINGS.minimap),
    tabSize: asNumber(data.tabSize, DEFAULT_VAULT_SETTINGS.tabSize, 1, 8),
    insertSpaces: asBool(data.insertSpaces, DEFAULT_VAULT_SETTINGS.insertSpaces),
    autoSave: asAutoSave(data.autoSave, DEFAULT_VAULT_SETTINGS.autoSave),
    autoSaveDelay: asNumber(data.autoSaveDelay, DEFAULT_VAULT_SETTINGS.autoSaveDelay, 200, 60000),
    templatesFolder: slashPath(asString(data.templatesFolder, DEFAULT_VAULT_SETTINGS.templatesFolder)).replace(/^\/+|\/+$/g, "") || "Templates",
    trashFolder: slashPath(asString(data.trashFolder, DEFAULT_VAULT_SETTINGS.trashFolder)).replace(/^\/+|\/+$/g, "") || ".ce-ade-vault/trash",
    showProperties: asBool(data.showProperties, DEFAULT_VAULT_SETTINGS.showProperties),
    showAliases: asBool(data.showAliases, DEFAULT_VAULT_SETTINGS.showAliases),
    hoverPreview: asBool(data.hoverPreview, DEFAULT_VAULT_SETTINGS.hoverPreview),
    useTrash: asBool(data.useTrash, DEFAULT_VAULT_SETTINGS.useTrash),
    recoveryLimit: asNumber(data.recoveryLimit, DEFAULT_VAULT_SETTINGS.recoveryLimit, 1, 100),
    inlineAgent: asString(data.inlineAgent, DEFAULT_VAULT_SETTINGS.inlineAgent),
    inlineModel: asString(data.inlineModel, DEFAULT_VAULT_SETTINGS.inlineModel),
    ghostText: asBool(data.ghostText, DEFAULT_VAULT_SETTINGS.ghostText),
    contextLimit: Math.round(asNumber(data.contextLimit, DEFAULT_VAULT_SETTINGS.contextLimit, 1000, 100000)),
  };
}

function parseLayout(value: unknown): Layout {
  const data = asRecord(value);
  if (!data) return emptyPane();
  if (data.kind === "pane" && typeof data.id === "string") {
    const tabs = Array.isArray(data.tabs) ? data.tabs.filter((item): item is string => typeof item === "string") : [];
    const active = typeof data.active === "string" && tabs.includes(data.active) ? data.active : tabs[0] ?? "";
    return { kind: "pane", id: data.id, tabs, active };
  }
  if (data.kind === "split" && typeof data.id === "string") {
    return {
      kind: "split",
      id: data.id,
      row: data.row !== false,
      ratio: asNumber(data.ratio, 0.5, 0.15, 0.85),
      first: parseLayout(data.first),
      second: parseLayout(data.second),
    };
  }
  return emptyPane();
}

export function parseVaultWorkspace(raw: unknown): VaultWorkspace {
  const data = asRecord(raw) ?? {};
  const layout = parseLayout(data.layout);
  const views: Record<string, KnowledgeView> = {};
  const rawViews = asRecord(data.views);
  if (rawViews) {
    for (const [key, value] of Object.entries(rawViews)) views[key] = asView(value, DEFAULT_VAULT_SETTINGS.defaultView);
  }
  const leftDefaultOrder = [...DEFAULT_KNOWLEDGE_LEFT_TOP, ...DEFAULT_KNOWLEDGE_LEFT_BOTTOM];
  const rightDefaultOrder = [...DEFAULT_KNOWLEDGE_RIGHT_TOP, ...DEFAULT_KNOWLEDGE_RIGHT_BOTTOM];
  const leftRead = readRailOrder(data.leftOrder, data.leftTopCount, leftDefaultOrder, DEFAULT_KNOWLEDGE_LEFT_TOP.length);
  const rightRead = readRailOrder(data.rightOrder, data.rightTopCount, rightDefaultOrder, DEFAULT_KNOWLEDGE_RIGHT_TOP.length);
  const railVersion = asNumber(data.railVersion, 1, 1, KNOWLEDGE_RAIL_VERSION);
  if (railVersion < 2) {
    const at = leftRead.order.indexOf("search");
    if (at >= 0) {
      leftRead.order.splice(at, 1);
      if (at < leftRead.topCount) leftRead.topCount -= 1;
      if (!rightRead.order.includes("search")) {
        rightRead.order.unshift("search");
        rightRead.topCount += 1;
      }
    }
  }
  // Only upgrade the old default. Keep custom orders and any later moves back to the left.
  if (
    railVersion < 3 &&
    leftRead.topCount === 8 && leftRead.order.join() === "files,tags,graph,dataview,bases,trash,recovery,commands" &&
    rightRead.topCount === 2 && rightRead.order.join() === "search,chat,broken,orphans"
  ) {
    leftRead.order = leftDefaultOrder;
    leftRead.topCount = DEFAULT_KNOWLEDGE_LEFT_TOP.length;
    rightRead.order = rightDefaultOrder;
    rightRead.topCount = DEFAULT_KNOWLEDGE_RIGHT_TOP.length;
  }
  const assigned = assignKnowledgeRailItems(leftRead.order, rightRead.order, leftRead.topCount, rightRead.topCount);
  const chatOpen = asBool(data.chatOpen, DEFAULT_VAULT_WORKSPACE.chatOpen);
  const chatWidth = asNumber(data.chatWidth, DEFAULT_VAULT_WORKSPACE.chatWidth, 260, 640);
  const leftPanels = knowledgeSidePanels(assigned.leftOrder);
  const rightPanels = knowledgeSidePanels(assigned.rightOrder);
  const parsedLeftView = asLeft(data.leftView);
  const leftActive = activePanelFor(assigned.leftOrder, parsedLeftView === "vault" ? "files" : parsedLeftView);
  const rightPanelView = activePanelFor(assigned.rightOrder, data.rightPanelView ?? "chat");
  const rightPanelOpen = rightPanels.length > 0 && (typeof data.rightPanelOpen === "boolean" ? data.rightPanelOpen : chatOpen);
  const rightPanelWidth = asNumber(data.rightPanelWidth, chatWidth, 220, 640);
  const leftOpen = leftPanels.length > 0 && asBool(data.leftOpen, true);
  const focusedPane = asString(data.focusedPane, DEFAULT_VAULT_WORKSPACE.focusedPane);
  // Move a visible legacy graph into the editor, keeping its button on the same rail.
  const graph = (data.leftView === "graph" && asBool(data.leftOpen, true))
    || (data.rightPanelView === "graph" && asBool(data.rightPanelOpen, chatOpen))
    ? openGraphInLayout(layout, focusedPane) : null;
  return {
    version: 1,
    sidebar: asNumber(data.sidebar, DEFAULT_VAULT_WORKSPACE.sidebar, 164, 420),
    rightWidth: asNumber(data.rightWidth, DEFAULT_VAULT_WORKSPACE.rightWidth, 180, 420),
    leftOpen: leftOpen && data.leftView !== "graph",
    rightOpen: asBool(data.rightOpen, true),
    leftView: leftActive ?? "files",
    rightView: asRight(data.rightView),
    railVersion: KNOWLEDGE_RAIL_VERSION,
    leftOrder: assigned.leftOrder,
    leftTopCount: assigned.leftTopCount,
    rightOrder: assigned.rightOrder,
    rightTopCount: assigned.rightTopCount,
    rightPanelOpen: rightPanelOpen && data.rightPanelView !== "graph",
    rightPanelView,
    rightPanelWidth,
    focusedPane: graph?.paneId ?? focusedPane,
    layout: graph?.layout ?? layout,
    views,
    chatOpen,
    chatWidth,
    chatAgent: asString(data.chatAgent, DEFAULT_VAULT_WORKSPACE.chatAgent),
    chatModel: asString(data.chatModel, DEFAULT_VAULT_WORKSPACE.chatModel),
    chatSession: typeof data.chatSession === "string" && isKnowledgeSession(data.chatSession) ? data.chatSession : DEFAULT_VAULT_WORKSPACE.chatSession,
  };
}

export function parseJsonFile(text: string) {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function serializeVaultFile(value: unknown) {
  return JSON.stringify(value, null, 2) + "\n";
}
