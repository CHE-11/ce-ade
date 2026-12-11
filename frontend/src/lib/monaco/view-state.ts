import type { editor } from "monaco-editor";

const viewStates = new Map<string, editor.ICodeEditorViewState>();

export function readViewState(id: string) {
  return viewStates.get(id) ?? null;
}

export function writeViewState(id: string, state: editor.ICodeEditorViewState | null) {
  if (state) viewStates.set(id, state);
  else viewStates.delete(id);
}

/** Keeps scroll and selection when a tab moves to another group and gets a new id. */
export function moveViewState(fromId: string, toId: string) {
  if (fromId === toId) return;
  const state = viewStates.get(fromId);
  viewStates.delete(fromId);
  if (state) viewStates.set(toId, state);
}

export function dropViewState(id: string) {
  viewStates.delete(id);
}
