import type { OpenInCommand } from "../../../types/git";

export const DEFAULT_EDITOR_KEY = "ce-ade.default-editor";
export const MENU_EDITORS_KEY = "ce-ade.menu-editors";
export const OPEN_IN_COMMANDS_KEY = "ce-ade.open-in-commands";
export const MAX_OPEN_IN_COMMANDS = 20;
export const OPEN_IN_PATH_TOKEN = "{path}";

export const EDITORS = [
  { id: "default", label: "Default editor", group: "Editors" },
  { id: "code", label: "VS Code", group: "Editors" },
  { id: "code-insiders", label: "VS Code Insiders", group: "Editors" },
  { id: "cursor", label: "Cursor", group: "Editors" },
  { id: "windsurf", label: "Windsurf", group: "Editors" },
  { id: "zed", label: "Zed", group: "Editors" },
  { id: "sublime", label: "Sublime Text", group: "Editors" },
  { id: "idea", label: "IntelliJ IDEA", group: "Editors" },
  { id: "webstorm", label: "WebStorm", group: "Editors" },
  { id: "pycharm", label: "PyCharm", group: "Editors" },
  { id: "goland", label: "GoLand", group: "JetBrains" },
  { id: "rustrover", label: "RustRover", group: "JetBrains" },
  { id: "rider", label: "Rider", group: "JetBrains" },
  { id: "clion", label: "CLion", group: "JetBrains" },
  { id: "phpstorm", label: "PhpStorm", group: "JetBrains" },
  { id: "rubymine", label: "RubyMine", group: "JetBrains" },
  { id: "orca", label: "Orca", group: "Workspaces" },
  { id: "muxel", label: "Muxel", group: "Workspaces" },
  { id: "paseo", label: "Paseo", group: "Workspaces" },
  { id: "emdash", label: "Emdash Classic", group: "Workspaces" },
  { id: "github-desktop", label: "GitHub Desktop", group: "Workspaces" },
  { id: "gitkraken", label: "GitKraken", group: "Workspaces" },
  { id: "opencode", label: "OpenCode", group: "Agents" },
  { id: "claude", label: "Claude Code", group: "Agents" },
  { id: "codex", label: "Codex", group: "Agents" },
  { id: "goose", label: "Goose", group: "Agents" },
  { id: "gemini", label: "Gemini CLI", group: "Agents" },
  { id: "copilot", label: "GitHub Copilot CLI", group: "Agents" },
  { id: "cursor-agent", label: "Cursor CLI", group: "Agents" },
  { id: "amp", label: "Amp", group: "Agents" },
  { id: "aider", label: "Aider", group: "Agents" },
  { id: "crush", label: "Crush", group: "Agents" },
  { id: "qwen", label: "Qwen Code", group: "Agents" },
] as const;

export type BuiltInEditorId = (typeof EDITORS)[number]["id"];
export type CustomEditorId = `custom-${string}`;
export type EditorId = BuiltInEditorId | CustomEditorId;
export type EditorGroupLabel = (typeof EDITORS)[number]["group"] | "Custom";
export type EditorChoice = { id: EditorId; label: string; group: EditorGroupLabel };
export type OpenTarget = "folder" | "file";

export const DEFAULT_EDITOR_ID: EditorId = "default";
export const DEFAULT_MENU_EDITORS: EditorId[] = ["default", "code", "cursor"];

const EDITOR_GROUPS = [
  { id: "editors", label: "Editors" },
  { id: "workspaces", label: "Workspaces" },
  { id: "agents", label: "Agents" },
] as const;

const CUSTOM_ID_PATTERN = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isBuiltInEditorId(value: string): value is BuiltInEditorId {
  return EDITORS.some((editor) => editor.id === value);
}

export function isCustomEditorId(value: string): value is CustomEditorId {
  return CUSTOM_ID_PATTERN.test(value);
}

/** Agents run in a terminal at a folder, so they are never the default and never open a file. */
export function isAgentId(value: string) {
  return EDITORS.some((editor) => editor.id === value && editor.group === "Agents");
}

export function isFolderOnlyId(value: string) {
  return EDITORS.some((editor) => editor.id === value && editor.group === "Workspaces") || isAgentId(value);
}

export function newOpenInCommand(): OpenInCommand {
  return { id: `custom-${crypto.randomUUID()}`, label: "", command: "" };
}

export function customChoices(commands: readonly OpenInCommand[] = readOpenInCommands()): EditorChoice[] {
  return commands
    .filter((command) => isCustomEditorId(command.id))
    .map((command) => ({ id: command.id as CustomEditorId, label: command.label.trim() || "Custom", group: "Custom" }));
}

function allChoices(commands: readonly OpenInCommand[]): EditorChoice[] {
  return [...EDITORS, ...customChoices(commands)];
}

export function normalizeEditor(value: string | null | undefined, commands: readonly OpenInCommand[] = readOpenInCommands()): EditorId {
  const id = value?.trim() ?? "";
  if (isBuiltInEditorId(id) && !isFolderOnlyId(id)) {
    return id;
  }
  if (isCustomEditorId(id) && commands.some((command) => command.id === id)) {
    return id;
  }
  return DEFAULT_EDITOR_ID;
}

export function normalizeMenuEditors(
  values: readonly string[] | null | undefined,
  commands: readonly OpenInCommand[] = readOpenInCommands(),
): EditorId[] {
  const chosen = new Set((values ?? []).map((value) => value.trim()));
  return allChoices(commands)
    .filter((editor) => chosen.has(editor.id))
    .map((editor) => editor.id);
}

export function editorById(id: string, commands: readonly OpenInCommand[] = readOpenInCommands()): EditorChoice {
  return allChoices(commands).find((editor) => editor.id === id) ?? EDITORS[0];
}

export function editorGroups() {
  return EDITOR_GROUPS.map((group) => ({
    ...group,
    editors: EDITORS.filter((editor) => editor.group === group.label),
  }));
}

export function editorsForMenu(selected: readonly string[] | null | undefined, target: OpenTarget = "folder") {
  const commands = readOpenInCommands();
  const enabled = new Set(normalizeMenuEditors(selected, commands));
  return allChoices(commands).filter((editor) => enabled.has(editor.id) && (target === "folder" || !isFolderOnlyId(editor.id)));
}

export function openInLabel(editor: Pick<EditorChoice, "id" | "label">) {
  return editor.id === "default" ? "Open in default editor" : `Open in ${editor.label}`;
}

export function gitignoreLabel(editor: Pick<EditorChoice, "id" | "label">) {
  return editor.id === "default" ? "Open .gitignore in default editor" : `Open .gitignore in ${editor.label}`;
}

export function editorTargetTitle(editor: Pick<EditorChoice, "id" | "label">, target: OpenTarget) {
  const name = editor.id === "default" ? "the default editor" : editor.label;
  if (isAgentId(editor.id)) {
    return target === "folder" ? `Start ${name} in a terminal at this folder` : `Start ${name} in a terminal at this repository`;
  }
  return target === "folder" ? `Open this folder in ${name}` : `Open this file in ${name}`;
}

export function fileOpenMode(editor: EditorId): "editor" | Exclude<EditorId, "default"> {
  if (editor === "default") {
    return "editor";
  }
  return editor;
}

/** Matches the Rust rules so a list the backend keeps is the list the menus show. */
export function normalizeOpenInCommands(values: readonly unknown[] | null | undefined): OpenInCommand[] {
  const kept: OpenInCommand[] = [];
  for (const value of values ?? []) {
    if (kept.length >= MAX_OPEN_IN_COMMANDS || typeof value !== "object" || value === null) {
      continue;
    }
    const { id, label, command } = value as Partial<Record<keyof OpenInCommand, unknown>>;
    if (typeof id !== "string" || typeof label !== "string" || typeof command !== "string") {
      continue;
    }
    const cleanId = id.trim();
    const cleanLabel = label.trim();
    const cleanCommand = command.trim();
    if (
      !isCustomEditorId(cleanId) ||
      kept.some((item) => item.id === cleanId) ||
      !cleanLabel ||
      cleanLabel.length > 80 ||
      !cleanCommand ||
      cleanCommand.length > 2000 ||
      /[\r\n\0]/.test(cleanCommand)
    ) {
      continue;
    }
    kept.push({ id: cleanId, label: cleanLabel, command: cleanCommand });
  }
  return kept;
}

export function openInCommandsError(commands: readonly OpenInCommand[]) {
  if (commands.length > MAX_OPEN_IN_COMMANDS) {
    return `Save up to ${MAX_OPEN_IN_COMMANDS} custom Open In entries.`;
  }
  for (const command of commands) {
    const label = command.label.trim();
    const body = command.command.trim();
    if (!label || !body) {
      return "Enter a name and an argument for each custom Open In entry.";
    }
    if (label.length > 80) {
      return "Open In names are limited to 80 characters.";
    }
    if (body.length > 2000) {
      return "Open In arguments are limited to 2000 characters.";
    }
    if (/[\r\n\0]/.test(body)) {
      return "Each Open In argument must be a single line.";
    }
  }
  return null;
}

export function readOpenInCommands(): OpenInCommand[] {
  try {
    const raw = localStorage.getItem(OPEN_IN_COMMANDS_KEY);
    if (raw === null) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeOpenInCommands(parsed) : [];
  } catch {
    return [];
  }
}

export function publishOpenInCommands(value: readonly OpenInCommand[] | null | undefined) {
  const next = normalizeOpenInCommands(value ?? []);
  try {
    localStorage.setItem(OPEN_IN_COMMANDS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota and private-mode failures; the choice still applies for this session.
  }
  return next;
}

export function readDefaultEditor(): EditorId {
  try {
    return normalizeEditor(localStorage.getItem(DEFAULT_EDITOR_KEY));
  } catch {
    return DEFAULT_EDITOR_ID;
  }
}

export function publishDefaultEditor(value: string | null | undefined) {
  const next = normalizeEditor(value);
  try {
    localStorage.setItem(DEFAULT_EDITOR_KEY, next);
  } catch {
    // Ignore quota and private-mode failures; the choice still applies for this session.
  }
  return next;
}

export function readMenuEditors(): EditorId[] {
  try {
    const raw = localStorage.getItem(MENU_EDITORS_KEY);
    if (raw === null) {
      return [...DEFAULT_MENU_EDITORS];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [...DEFAULT_MENU_EDITORS];
    }
    return normalizeMenuEditors(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return [...DEFAULT_MENU_EDITORS];
  }
}

export function publishMenuEditors(value: readonly string[] | null | undefined) {
  const next = value == null ? [...DEFAULT_MENU_EDITORS] : normalizeMenuEditors(value);
  try {
    localStorage.setItem(MENU_EDITORS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota and private-mode failures; the choice still applies for this session.
  }
  return next;
}
