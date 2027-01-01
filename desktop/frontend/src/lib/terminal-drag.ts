import { useSyncExternalStore } from "react";
import { MAX_GROUPS, useEditor } from "./stores/editor";
import { useTerminals } from "./stores/terminals";
import type { RailEditorDrop } from "./rail-drag";
import { handoffTerminalSession } from "./terminal-session";

export type TerminalDrag = {
  key: string;
  title: string;
  x: number;
  y: number;
  /** Visible pane key in TerminalPanel when joining a split group. */
  target: string | null;
  sidebar: { key: string; after: boolean } | null;
  /** Editor group or tab strip under the pointer when dropping into EditorArea. */
  editor: RailEditorDrop | null;
};

let drag: TerminalDrag | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function sameEditor(left: RailEditorDrop | null, right: RailEditorDrop | null) {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.groupId === right.groupId && left.zone === right.zone && left.tabGroupId === right.tabGroupId && left.dropIndex === right.dropIndex;
}

function same(left: TerminalDrag | null, right: TerminalDrag | null) {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.key === right.key &&
    left.title === right.title &&
    left.x === right.x &&
    left.y === right.y &&
    left.target === right.target &&
    left.sidebar?.key === right.sidebar?.key &&
    left.sidebar?.after === right.sidebar?.after &&
    sameEditor(left.editor, right.editor)
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const skipDrag = () => () => {};

export function getTerminalDrag() {
  return drag;
}

export function setTerminalDrag(next: TerminalDrag | null) {
  if (same(drag, next)) return;
  drag = next;
  emit();
}

export function useTerminalDrag() {
  return useSyncExternalStore(subscribe, getTerminalDrag);
}

export function useTerminalDragActive(active = true) {
  return useSyncExternalStore(active ? subscribe : skipDrag, () => active && drag !== null);
}

export function useTerminalStripDropIndex(groupId: string) {
  return useSyncExternalStore(subscribe, () => (drag?.editor?.tabGroupId === groupId ? drag.editor.dropIndex : null));
}

export function useTerminalBodyZone(groupId: string) {
  return useSyncExternalStore(subscribe, () => (drag?.editor?.groupId === groupId && !drag.editor.tabGroupId ? drag.editor.zone : null));
}

/** Moves a panel terminal into an editor group or split pane, preserving its live PTY session. */
export function dropTerminalToEditor(terminalKey: string, drop: RailEditorDrop): { ok: boolean; error?: string } {
  const terminal = useTerminals.getState().terminals.find((item) => item.key === terminalKey);
  if (!terminal) return { ok: false };
  const editor = useEditor.getState();
  const groupId = editor.groups.some((group) => group.id === drop.groupId) ? drop.groupId : editor.activeGroup;
  const targetGroup = drop.tabGroupId ?? groupId;
  const tabId = editor.openTerminal(terminal.cwd, {
    group: targetGroup,
    index: drop.tabGroupId !== null ? (drop.dropIndex ?? undefined) : undefined,
    shell: terminal.program,
    title: terminal.title,
    shellName: terminal.shell,
    exited: terminal.exited,
    exitCode: terminal.exitCode,
    hasCommand: Boolean(terminal.task || terminal.command.trim()),
  });
  if (!tabId) {
    return { ok: false, error: "Could not move terminal to the editor. At most 12 terminal tabs can be open at once." };
  }
  const created = useEditor.getState().tabs[tabId];
  if (!created || created.kind !== "terminal") return { ok: false };
  handoffTerminalSession(terminal.key, created.key);
  if (drop.tabGroupId === null && drop.zone && drop.zone !== "center" && useEditor.getState().groups.length < MAX_GROUPS) {
    useEditor.getState().splitWith(groupId, drop.zone, tabId);
  }
  useTerminals.getState().remove(terminal.key);
  return { ok: true };
}
