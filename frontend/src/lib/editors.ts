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

const CUSTOM_ID_PATTERN = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export function editorById(id: string): EditorChoice {
  return EDITORS.find((editor) => editor.id === id) ?? EDITORS[0];
}

export function editorsForMenu(selected: readonly string[] | null | undefined, target: OpenTarget = "folder") {
  const enabled = new Set((selected ?? DEFAULT_MENU_EDITORS).map((value) => value.trim()));
  return EDITORS.filter((editor) => enabled.has(editor.id) && (target === "folder" || !isFolderOnlyId(editor.id)));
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
