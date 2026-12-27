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
export type KnowledgeLeftView = "files" | "search" | "tags" | "graph" | "dataview" | "bases" | "tasks" | "broken" | "orphans" | "trash" | "recovery" | "vault";
export type KnowledgeRightView = "backlinks" | "outline" | "outgoing" | "properties" | "history";
export type KnowledgeAutoSave = "off" | "afterDelay" | "onFocusChange";

export type VaultSettings = {
  version: 1;
  defaultView: KnowledgeView;
  newNoteFolder: string;
  dailyNotesFolder: string;
  attachmentFolder: string;
  showBacklinks: boolean;
  readableLineLength: boolean;
  showFrontmatter: boolean;
  createMissingNotes: boolean;
  openLinksInNewPane: boolean;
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
  dailyNotesFolder: "Daily",
  attachmentFolder: "attachments",
  showBacklinks: true,
  readableLineLength: true,
  showFrontmatter: false,
  createMissingNotes: true,
  openLinksInNewPane: false,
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

function asLeft(value: unknown): KnowledgeLeftView {
  return value === "search" || value === "tags" || value === "graph" || value === "dataview" || value === "bases" || value === "tasks" || value === "broken" || value === "orphans" || value === "trash" || value === "recovery" || value === "vault" || value === "files"
    ? value : "files";
}

function asRight(value: unknown): KnowledgeRightView {
  return value === "outline" || value === "outgoing" || value === "backlinks" || value === "properties" || value === "history" ? value : "backlinks";
}

export function parseVaultSettings(raw: unknown): VaultSettings {
  const data = asRecord(raw) ?? {};
  return {
    version: 1,
    defaultView: asView(data.defaultView, DEFAULT_VAULT_SETTINGS.defaultView),
    newNoteFolder: slashPath(asString(data.newNoteFolder, DEFAULT_VAULT_SETTINGS.newNoteFolder)).replace(/^\/+|\/+$/g, ""),
    dailyNotesFolder: slashPath(asString(data.dailyNotesFolder, DEFAULT_VAULT_SETTINGS.dailyNotesFolder)).replace(/^\/+|\/+$/g, "") || "Daily",
    attachmentFolder: slashPath(asString(data.attachmentFolder, DEFAULT_VAULT_SETTINGS.attachmentFolder)).replace(/^\/+|\/+$/g, "") || "attachments",
    showBacklinks: asBool(data.showBacklinks, DEFAULT_VAULT_SETTINGS.showBacklinks),
    readableLineLength: asBool(data.readableLineLength, DEFAULT_VAULT_SETTINGS.readableLineLength),
    showFrontmatter: asBool(data.showFrontmatter, DEFAULT_VAULT_SETTINGS.showFrontmatter),
    createMissingNotes: asBool(data.createMissingNotes, DEFAULT_VAULT_SETTINGS.createMissingNotes),
    openLinksInNewPane: asBool(data.openLinksInNewPane, DEFAULT_VAULT_SETTINGS.openLinksInNewPane),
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
  return {
    version: 1,
    sidebar: asNumber(data.sidebar, DEFAULT_VAULT_WORKSPACE.sidebar, 164, 420),
    rightWidth: asNumber(data.rightWidth, DEFAULT_VAULT_WORKSPACE.rightWidth, 180, 420),
    leftOpen: asBool(data.leftOpen, true),
    rightOpen: asBool(data.rightOpen, true),
    leftView: asLeft(data.leftView),
    rightView: asRight(data.rightView),
    focusedPane: asString(data.focusedPane, DEFAULT_VAULT_WORKSPACE.focusedPane),
    layout,
    views,
    chatOpen: asBool(data.chatOpen, DEFAULT_VAULT_WORKSPACE.chatOpen),
    chatWidth: asNumber(data.chatWidth, DEFAULT_VAULT_WORKSPACE.chatWidth, 260, 640),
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
