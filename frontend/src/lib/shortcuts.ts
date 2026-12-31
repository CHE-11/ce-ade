import { foldCommands } from "./fold-level";
import { type CommandGroup, keybindingLabel, normalizeKeybinding } from "./commands";

export type ShortcutCommand = {
  id: string;
  label: string;
  group: CommandGroup;
  /** Built-in shortcut. Empty when the command has none. */
  binding: string;
};

/** The physical Control key. On Windows and Linux that is `Mod`. */
const CTRL = typeof navigator !== "undefined" && /mac/i.test(navigator.platform) ? "Ctrl" : "Mod";

const SPECIAL_KEYS = new Set([
  "Tab",
  "Enter",
  "Escape",
  "Space",
  "Delete",
  "Backspace",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Backquote",
  "Backslash",
  "Comma",
  "Period",
  "Slash",
  "Equal",
  "Minus",
]);

const MODIFIERS = new Set(["Mod", "Ctrl", "Alt", "Shift"]);

/** Commands the Keyboard Shortcuts panel can show and change. */
export const SHORTCUT_COMMANDS: ShortcutCommand[] = [
  { id: "new-window", label: "New Window", group: "File", binding: "Mod+Alt+Shift+N" },
  { id: "new-tab", label: "New tab", group: "File", binding: "Mod+Shift+N" },
  { id: "new-file", label: "New file", group: "File", binding: "" },
  { id: "new-folder", label: "New folder", group: "File", binding: "" },
  { id: "save", label: "Save", group: "File", binding: "Mod+S" },
  { id: "save-all", label: "Save all", group: "File", binding: "Mod+K S" },
  { id: "revert", label: "Revert file", group: "File", binding: "" },
  { id: "close-tab", label: "Close tab", group: "File", binding: "Mod+W" },
  { id: "close-archive-tab", label: "Close and archive tab", group: "File", binding: "Mod+Shift+W" },
  { id: "close-saved", label: "Close saved tabs", group: "File", binding: "Mod+K U" },
  { id: "close-all", label: "Close all tabs", group: "File", binding: "Mod+K W" },

  { id: "format", label: "Format document", group: "Edit", binding: "Shift+Alt+F" },
  { id: "find", label: "Find in file", group: "Edit", binding: "" },
  { id: "replace", label: "Replace in file", group: "Edit", binding: "" },
  { id: "search-files", label: "Search in files", group: "Edit", binding: "Mod+Shift+F" },
  { id: "replace-files", label: "Replace in files", group: "Edit", binding: "Mod+Shift+H" },

  { id: "agent-workspaces", label: "Review Agent workspace", group: "Git", binding: "Mod+Alt+W" },
  { id: "command-palette", label: "Show all commands", group: "View", binding: "Mod+Shift+P" },
  { id: "split-editor", label: "Split editor right", group: "View", binding: "Mod+Backslash" },
  { id: "open-browser", label: "Open browser", group: "View", binding: "Mod+Shift+B" },
  { id: "open-terminal", label: "Open terminal", group: "View", binding: "" },
  { id: "toggle-side", label: "Toggle primary side bar", group: "View", binding: "Mod+B" },
  { id: "toggle-bottom", label: "Toggle bottom panel", group: "View", binding: "Mod+J" },
  { id: "toggle-right", label: "Toggle secondary side bar", group: "View", binding: "Mod+Alt+B" },
  { id: "zen", label: "Toggle zen mode", group: "View", binding: "Mod+K Z" },
  { id: "show-projects", label: "Show Projects", group: "View", binding: "" },
  { id: "show-explorer", label: "Show Explorer", group: "View", binding: "Mod+Shift+E" },
  { id: "show-search", label: "Show Search", group: "View", binding: "" },
  { id: "show-scm", label: "Show Source Control", group: "View", binding: "Mod+Shift+G" },
  { id: "show-tasks", label: "Show Tasks", group: "View", binding: "" },
  { id: "show-skills", label: "Show Skills", group: "View", binding: "" },
  { id: "show-plugins", label: "Show Plugins", group: "View", binding: "" },
  { id: "show-chat", label: "Show Chat", group: "View", binding: "" },
  { id: "show-history", label: "Show Agent History", group: "View", binding: "" },
  { id: "show-logs", label: "Show Logs", group: "View", binding: "" },
  { id: "show-usage", label: "Show resource usage in Logs", group: "View", binding: "" },
  { id: "show-connect", label: "Show Connect", group: "View", binding: "" },
  { id: "show-endpointer", label: "Show Endpointer", group: "View", binding: "" },
  ...foldCommands,
  { id: "show-ai-usage", label: "Show AI Usage", group: "View", binding: "" },
  { id: "show-models", label: "Show Models", group: "View", binding: "" },
  { id: "show-dashboard", label: "Open Dashboard", group: "View", binding: "" },
  { id: "show-modes", label: "Open Modes", group: "View", binding: "" },
  { id: "settings-shortcuts", label: "Keyboard shortcuts", group: "View", binding: "" },
  { id: "reveal-active", label: "Reveal active file in Explorer", group: "View", binding: "" },

  { id: "quick-open", label: "Go to file", group: "Go", binding: "Mod+P" },
  { id: "go-to-line", label: "Go to line", group: "Go", binding: "Mod+G" },
  { id: "go-to-symbol", label: "Go to symbol in file", group: "Go", binding: "Mod+Shift+O" },
  { id: "next-tab", label: "Next tab", group: "Go", binding: `${CTRL}+Tab` },
  { id: "previous-tab", label: "Previous tab", group: "Go", binding: `${CTRL}+Shift+Tab` },
  { id: "next-tab-page", label: "Next tab (page)", group: "Go", binding: "Mod+PageDown" },
  { id: "previous-tab-page", label: "Previous tab (page)", group: "Go", binding: "Mod+PageUp" },

  { id: "select-project", label: "Select a project by name", group: "Project", binding: "" },
  { id: "open-standalone", label: "Open File…", group: "File", binding: "Mod+O" },
  { id: "new-project", label: "New project", group: "Project", binding: "" },
  { id: "add-project", label: "Add project folder", group: "Project", binding: "" },
  { id: "clone-project", label: "Clone repository", group: "Project", binding: "" },
  { id: "clone-gist", label: "Clone gist", group: "Project", binding: "" },
  { id: "create-repo", label: "Create repository", group: "Project", binding: "" },
  { id: "create-gist", label: "Create gist", group: "Project", binding: "" },
  { id: "close-project", label: "Close project", group: "Project", binding: "" },
  { id: "reindex", label: "Rebuild file index", group: "Project", binding: "" },
  { id: "reveal-project", label: "Reveal project in file manager", group: "Project", binding: "" },

  { id: "refresh", label: "Refresh repositories", group: "Git", binding: "" },
  { id: "pull-active", label: "Pull", group: "Git", binding: "" },
  { id: "push-active", label: "Push", group: "Git", binding: "" },
  { id: "pull-all", label: "Pull all repositories", group: "Git", binding: "" },
  { id: "push-all", label: "Push all repositories", group: "Git", binding: "" },
  { id: "show-pull-requests", label: "Show Pull Request", group: "View", binding: "" },
  { id: "show-issues", label: "Show Issues", group: "View", binding: "" },
  { id: "switch-branch", label: "Switch or create branch", group: "Git", binding: "" },
  { id: "commit-graph", label: "Show commit graph", group: "Git", binding: "" },
  { id: "view-prs", label: "View pull requests", group: "Git", binding: "" },
  { id: "create-pr", label: "Create pull request", group: "Git", binding: "" },
  { id: "undo-last", label: "Undo last git action", group: "Git", binding: "" },
  { id: "undo-commit", label: "Undo last commit", group: "Git", binding: "" },
  { id: "match-remote", label: "Make branch match GitHub", group: "Git", binding: "" },
  { id: "restore-hidden", label: "Restore hidden repositories", group: "Git", binding: "" },
  { id: "clear-commits", label: "Clear commit messages", group: "Git", binding: "" },

  { id: "agent-focus", label: "Ask the agent", group: "Agent", binding: "Mod+I" },
  { id: "agent-focus-alt", label: "Ask the agent (alternate)", group: "Agent", binding: "Mod+Shift+A" },
  { id: "agent-open-editor", label: "Open agent in editor", group: "Agent", binding: "" },
  { id: "agent-add-selection", label: "Add selection to agent", group: "Agent", binding: "Mod+L" },
  { id: "agent-new-chat", label: "New agent chat", group: "Agent", binding: "Mod+N" },
  { id: "agent-cancel", label: "Stop the agent", group: "Agent", binding: "" },
  { id: "agent-clear", label: "Clear agent transcript", group: "Agent", binding: "" },
  { id: "agent-check", label: "Test ce-ade runtime", group: "Agent", binding: "" },

  { id: "new-terminal", label: "New terminal", group: "Terminal", binding: "Mod+Shift+Backquote" },
  { id: "run-file", label: "Run file", group: "Terminal", binding: "Mod+Alt+N" },
  { id: "toggle-terminal", label: "Toggle terminal", group: "Terminal", binding: `${CTRL}+Backquote` },
  { id: "clear-terminal", label: "Clear terminal", group: "Terminal", binding: "" },

  { id: "settings", label: "Open settings", group: "Settings", binding: "Mod+Comma" },
  { id: "settings-appearance", label: "Appearance settings", group: "Settings", binding: "" },
  { id: "settings-editor", label: "Editor settings", group: "Settings", binding: "" },
  { id: "settings-runner", label: "Code Runner settings", group: "Settings", binding: "" },
  { id: "settings-agents", label: "AI Agent settings", group: "Settings", binding: "" },
  { id: "settings-mcp", label: "MCP settings", group: "Settings", binding: "" },
  { id: "settings-git", label: "Git settings", group: "Settings", binding: "" },
  { id: "settings-browser", label: "Browser settings", group: "Settings", binding: "" },
  { id: "settings-ai", label: "AI commit settings", group: "Settings", binding: "" },
  { id: "check-updates", label: "Check for updates", group: "Settings", binding: "" },
];

const SHORTCUT_BY_ID = new Map(SHORTCUT_COMMANDS.map((command) => [command.id, command]));

function isKey(key: string) {
  return /^[A-Z0-9]$/.test(key) || /^F([1-9]|1[0-2])$/.test(key) || SPECIAL_KEYS.has(key);
}

/** Why a shortcut cannot be saved. Empty when the binding is usable. */
export function keybindingProblem(binding: string) {
  const normalized = normalizeKeybinding(binding);
  if (!normalized) return "Press a key combination.";
  const parts = normalized.split(" ");
  if (parts.length > 2) return "A shortcut can have two parts.";
  for (const part of parts) {
    const keys = part.split("+");
    const key = keys[keys.length - 1] ?? "";
    if (!key || MODIFIERS.has(key)) return "That shortcut is incomplete.";
    if (!isKey(key)) return "That key is not supported.";
    const mods = keys.slice(0, -1);
    if (mods.some((item) => !MODIFIERS.has(item))) return "That shortcut is incomplete.";
    if (new Set(mods).size !== mods.length) return "That shortcut repeats a modifier.";
  }
  const first = parts[0]?.split("+") ?? [];
  const firstKey = first[first.length - 1] ?? "";
  const firstMods = first.slice(0, -1);
  const functionKey = /^F([1-9]|1[0-2])$/.test(firstKey);
  if (!functionKey && !firstMods.some((item) => item === "Mod" || item === "Ctrl" || item === "Alt")) {
    return "Include Ctrl or Alt so the shortcut does not type into a text field.";
  }
  return null;
}

function fallbackBinding(id: string) {
  const binding = SHORTCUT_BY_ID.get(id)?.binding ?? "";
  return binding ? normalizeKeybinding(binding) : "";
}

/**
 * Saved overrides, with blank meaning "no shortcut".
 * Values that match the built-in shortcut or cannot be used are left out.
 * Ids this version does not know are kept so a newer settings file still round-trips.
 */
export function cleanKeybindings(raw: Record<string, string> | null | undefined) {
  const next: Record<string, string> = {};
  if (!raw) return next;
  for (const [id, value] of Object.entries(raw)) {
    const key = id.trim();
    if (!key || typeof value !== "string") continue;
    const text = value.trim();
    if (!text) {
      if (!SHORTCUT_BY_ID.has(key) || fallbackBinding(key)) next[key] = "";
      continue;
    }
    if (keybindingProblem(text)) continue;
    const normalized = normalizeKeybinding(text);
    if (normalized === fallbackBinding(key)) continue;
    next[key] = normalized;
  }
  return next;
}

/**
 * The shortcut a command should use.
 * A catalog command uses its built-in shortcut unless an override replaces or clears it.
 * A command outside the catalog keeps `fallback` until an override is saved.
 */
export function applyShortcut(id: string, fallback: string | undefined, overrides: Record<string, string> | null | undefined) {
  const known = SHORTCUT_BY_ID.has(id);
  const overridden = Boolean(overrides && Object.prototype.hasOwnProperty.call(overrides, id));
  if (!known && !overridden) return fallback;
  return shortcutBinding(id, overrides);
}

/** The shortcut that runs, after applying a saved override. */
export function shortcutBinding(id: string, overrides: Record<string, string> | null | undefined) {
  const fallback = fallbackBinding(id);
  if (!overrides || !Object.prototype.hasOwnProperty.call(overrides, id)) {
    return fallback || undefined;
  }
  const raw = overrides[id] ?? "";
  if (!raw.trim()) return undefined;
  if (keybindingProblem(raw)) return fallback || undefined;
  return normalizeKeybinding(raw);
}

export function shortcutLabel(id: string, overrides: Record<string, string> | null | undefined) {
  const binding = shortcutBinding(id, overrides);
  return binding ? keybindingLabel(binding) : null;
}

export function withShortcut(overrides: Record<string, string>, id: string, binding: string) {
  const normalized = normalizeKeybinding(binding);
  if (!normalized || keybindingProblem(normalized)) return overrides;
  const next = { ...overrides };
  if (normalized === fallbackBinding(id)) delete next[id];
  else next[id] = normalized;
  return next;
}

/** Removes the shortcut. A command with a built-in shortcut stores an empty override. */
export function withoutShortcut(overrides: Record<string, string>, id: string) {
  const next = { ...overrides };
  if (fallbackBinding(id)) next[id] = "";
  else delete next[id];
  return next;
}

export function resetShortcut(overrides: Record<string, string>, id: string) {
  const next = { ...overrides };
  delete next[id];
  return next;
}

export function resetShortcuts(overrides: Record<string, string>) {
  const next: Record<string, string> = {};
  for (const [id, value] of Object.entries(overrides)) {
    if (!SHORTCUT_BY_ID.has(id)) next[id] = value;
  }
  return next;
}

export function shortcutChanged(overrides: Record<string, string>, id: string) {
  return Object.prototype.hasOwnProperty.call(overrides, id);
}

/** Other commands that use the same shortcut. */
export function shortcutConflicts(id: string, overrides: Record<string, string>) {
  const binding = shortcutBinding(id, overrides);
  if (!binding) return [];
  const normalized = normalizeKeybinding(binding);
  const labels: string[] = [];
  for (const command of SHORTCUT_COMMANDS) {
    if (command.id === id) continue;
    const other = shortcutBinding(command.id, overrides);
    if (other && normalizeKeybinding(other) === normalized) labels.push(command.label);
  }
  return labels;
}

export function sameShortcuts(left: Record<string, string>, right: Record<string, string>) {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if ((left[key] ?? "") !== (right[key] ?? "")) return false;
  }
  return true;
}
