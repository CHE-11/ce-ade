import { eventBinding, keybindingLabel, normalizeKeybinding } from "./commands";
import { keybindingProblem } from "./shortcuts";

export const knowledgeShortcuts = [
  { id: "new-note", label: "New note", binding: "Mod+N" },
  { id: "delete-file", label: "Delete file", binding: "Mod+D" },
  { id: "close-tab", label: "Close tab", binding: "Mod+W" },
  { id: "save-note", label: "Save note", binding: "Mod+S" },
  { id: "quick-switcher", label: "Quick switcher", binding: "Mod+P", alternate: "Mod+O" },
  { id: "command-palette", label: "Command palette", binding: "Mod+Shift+P" },
  { id: "show-search", label: "Search notes", binding: "Mod+Shift+F" },
  { id: "toggle-reading", label: "Cycle note view", binding: "Mod+E" },
  { id: "split-right", label: "Split right", binding: "Mod+Backslash" },
  { id: "split-down", label: "Split down", binding: "" },
  { id: "next-tab", label: "Next tab", binding: "Mod+Tab" },
  { id: "previous-tab", label: "Previous tab", binding: "Mod+Shift+Tab" },
  { id: "nav-back", label: "Navigate back", binding: "Alt+ArrowLeft", alternate: "Mod+[" },
  { id: "nav-forward", label: "Navigate forward", binding: "Alt+ArrowRight", alternate: "Mod+]" },
  { id: "vault-settings", label: "Vault settings", binding: "Mod+Comma" },
  { id: "insert-template", label: "Insert template", binding: "" },
  { id: "show-graph", label: "Open graph", binding: "" },
  { id: "show-outline", label: "Show outline", binding: "" },
] as const;

type Overrides = Record<string, string>;
type Shortcut = typeof knowledgeShortcuts[number];

function bindings(item: Shortcut, overrides: Overrides) {
  const key = overrides[item.id] ?? item.binding;
  return key === item.binding && "alternate" in item ? [key, item.alternate] : [key];
}

export function knowledgeShortcutLabel(id: string, overrides: Overrides, primaryOnly = false) {
  const item = knowledgeShortcuts.find(entry => entry.id === id);
  if (!item) return "";
  const keys = bindings(item, overrides);
  return primaryOnly ? keybindingLabel(keys[0]) : keys.filter(Boolean).map(keybindingLabel).join(" / ");
}

export function knowledgeKey(event: KeyboardEvent) {
  const key = eventBinding(event);
  if (key || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return key;
  if (event.code === "BracketLeft" || event.key === "[") return "Mod+[";
  if (event.code === "BracketRight" || event.key === "]") return "Mod+]";
  return null;
}

export function knowledgeCommand(key: string, overrides: Overrides) {
  if (!key) return;
  return knowledgeShortcuts.find(item => bindings(item, overrides).includes(key))?.id;
}

export function knowledgeShortcutAction(key: string, overrides: Overrides, target: Element, editor: HTMLElement | null) {
  const command = knowledgeCommand(key, overrides);
  if (command !== "delete-file") return command;
  // Never fall back to the active file for an empty tree selection or a side panel.
  if (target.closest("[data-explorer-tree]")) return "delete-selection";
  if (target === target.ownerDocument.body || editor?.contains(target)) return command;
}

export function knowledgeShortcutProblem(id: string, key: string, overrides: Overrides) {
  if (!key) return null;
  if (key !== "Mod+[" && key !== "Mod+]") {
    const problem = keybindingProblem(key);
    if (problem) return problem;
    if (key.includes(" ")) return "Use a single key combination.";
  }
  const item = knowledgeShortcuts.find(entry => entry.id === id);
  if (!item) return "Unknown command.";
  const keys = bindings(item, { [id]: key });
  const conflict = knowledgeShortcuts.find(other => other.id !== id &&
    bindings(other, overrides).some(binding => keys.includes(binding)));
  return conflict ? "Already assigned to " + conflict.label + "." : null;
}

export function parseKnowledgeShortcuts(raw: unknown): Overrides {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const overrides: Overrides = {};
  for (const item of knowledgeShortcuts) {
    const value = (raw as Record<string, unknown>)[item.id];
    if (typeof value !== "string") continue;
    const key = normalizeKeybinding(value);
    if (key !== item.binding) overrides[item.id] = key;
  }
  // Resolve conflicts after reading all keys so swapped shortcuts round-trip.
  let rejected;
  do {
    rejected = Object.keys(overrides).find(id => knowledgeShortcutProblem(id, overrides[id], overrides));
    if (rejected) delete overrides[rejected];
  } while (rejected);
  return overrides;
}
