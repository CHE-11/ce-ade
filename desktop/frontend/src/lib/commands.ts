import { useEffect, useRef } from "react";

export type CommandGroup = "File" | "Edit" | "View" | "Go" | "Project" | "Git" | "Agent" | "Terminal" | "Settings";

export const COMMAND_GROUPS: CommandGroup[] = ["File", "Edit", "View", "Go", "Project", "Git", "Agent", "Terminal", "Settings"];

export type Command = {
  id: string;
  label: string;
  group: CommandGroup;
  keywords?: string;
  /** `Mod` is Ctrl, or Cmd on macOS. A space separates chord parts: `Mod+K Z`. */
  keybinding?: string;
  disabled?: boolean;
  /** Keep a disabled command discoverable in Quick Open with its explanation. */
  disabledReason?: string;
  /** Also runs while a text field outside the editor has focus. */
  global?: boolean;
  run: () => void;
};

const MAC = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);
const CHORD_TIMEOUT_MS = 1500;

/** Turns `Mod+Shift+P` into a label for the current platform. */
export function keybindingLabel(binding: string) {
  return binding
    .split(" ")
    .map((part) =>
      part
        .split("+")
        .map((key) => {
          if (key === "Mod") return MAC ? "⌘" : "Ctrl";
          if (key === "Alt") return MAC ? "⌥" : "Alt";
          if (key === "Shift") return MAC ? "⇧" : "Shift";
          if (key === "Backquote") return "`";
          if (key === "Backslash") return "\\";
          if (key === "Comma") return ",";
          return key;
        })
        .join(MAC ? "" : "+"),
    )
    .join(" ");
}

function keyName(event: KeyboardEvent) {
  const code = event.code;
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code === "Backquote" || code === "Backslash" || code === "Comma" || code === "Period" || code === "Slash") return code;
  if (code === "Equal" || code === "Minus") return code;
  const special = ["Tab", "Enter", "Escape", "Space", "Delete", "Backspace", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
  if (special.includes(code)) return code;
  return null;
}

export function eventBinding(event: KeyboardEvent) {
  const key = keyName(event);
  if (!key) return null;
  const parts: string[] = [];
  if (MAC ? event.metaKey : event.ctrlKey) parts.push("Mod");
  if (MAC && event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

const KEY_NAMES: Record<string, string> = {
  mod: "Mod",
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  tab: "Tab",
  enter: "Enter",
  escape: "Escape",
  space: "Space",
  delete: "Delete",
  backspace: "Backspace",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  backquote: "Backquote",
  backslash: "Backslash",
  comma: "Comma",
  period: "Period",
  slash: "Slash",
  equal: "Equal",
  minus: "Minus",
};

function canonicalToken(token: string) {
  const mapped = KEY_NAMES[token.toLowerCase()];
  if (mapped) return mapped;
  if (/^f([1-9]|1[0-2])$/i.test(token)) return token.toUpperCase();
  if (/^[a-z0-9]$/i.test(token)) return token.toUpperCase();
  return token;
}

/** Canonical `Mod+Shift+P` form. A space separates the two parts of a chord. */
export function normalizeKeybinding(binding: string) {
  return binding
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => {
      const keys = part
        .split("+")
        .map((token) => canonicalToken(token.trim()))
        .filter(Boolean);
      const key = keys.pop() ?? "";
      const order = ["Mod", "Ctrl", "Alt", "Shift"];
      return [...order.filter((item) => keys.includes(item)), key].filter(Boolean).join("+");
    })
    .filter(Boolean)
    .join(" ");
}

function normalize(binding: string) {
  return normalizeKeybinding(binding);
}

/** While a shortcut is being recorded, command shortcuts stay out of the way. */
let shortcutCapture = false;

export function setShortcutCapture(active: boolean) {
  shortcutCapture = active;
}

export function isShortcutCapture() {
  return shortcutCapture;
}

function typingOutsideEditor(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest(".monaco-editor") || target.closest(".xterm")) return false;
  return target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement || target.matches('[role="combobox"]');
}

/** Runs commands from their keybindings. Supports two-part chords such as `Mod+K Z`. */
export function useKeybindings(commands: readonly Command[], enabled = true) {
  const commandsRef = useRef(commands);
  commandsRef.current = commands;
  const pendingRef = useRef<{ first: string; timer: number } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const clearPending = () => {
      if (pendingRef.current) {
        window.clearTimeout(pendingRef.current.timer);
        pendingRef.current = null;
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (shortcutCapture || event.defaultPrevented || event.isComposing) return;
      const pressed = eventBinding(event);
      if (!pressed) return;
      if (document.querySelector("[aria-modal='true']")) {
        clearPending();
        return;
      }
      const typing = typingOutsideEditor(event.target);
      const available = commandsRef.current.filter((command) => command.keybinding && !command.disabled && (!typing || command.global));
      const pending = pendingRef.current;
      if (pending) {
        clearPending();
        const chord = `${pending.first} ${pressed}`;
        const match = available.find((command) => normalize(command.keybinding ?? "") === chord);
        if (match) {
          event.preventDefault();
          event.stopPropagation();
          match.run();
        }
        return;
      }
      const exact = available.find((command) => normalize(command.keybinding ?? "") === pressed);
      if (exact) {
        event.preventDefault();
        event.stopPropagation();
        exact.run();
        return;
      }
      const startsChord = available.some((command) => normalize(command.keybinding ?? "").startsWith(`${pressed} `));
      if (startsChord) {
        event.preventDefault();
        event.stopPropagation();
        pendingRef.current = { first: pressed, timer: window.setTimeout(clearPending, CHORD_TIMEOUT_MS) };
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      clearPending();
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [enabled]);
}

/** Simple fuzzy score: every query character must appear in order. Higher is better. */
export function fuzzyScore(text: string, query: string) {
  const haystack = text.toLowerCase();
  const needle = query.toLowerCase().trim();
  if (!needle) return 1;
  let index = 0;
  let score = 0;
  let streak = 0;
  for (const char of needle) {
    if (char === " ") continue;
    const found = haystack.indexOf(char, index);
    if (found < 0) return 0;
    streak = found === index ? streak + 1 : 0;
    score += 1 + streak * 2 + (found === 0 || /[\s:/._-]/.test(haystack[found - 1] ?? "") ? 3 : 0);
    index = found + 1;
  }
  return score;
}
