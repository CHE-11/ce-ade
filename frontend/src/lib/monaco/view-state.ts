import type { editor } from "monaco-editor";

const viewStates = new Map<string, editor.ICodeEditorViewState>();

function viewKey(project: string | null, id: string) {
  return `${project ?? ""}\u0000${id}`;
}

export function readViewState(project: string | null, id: string) {
  return viewStates.get(viewKey(project, id)) ?? null;
}

export function writeViewState(project: string | null, id: string, state: editor.ICodeEditorViewState | null) {
  const key = viewKey(project, id);
  if (state) viewStates.set(key, state);
  else viewStates.delete(key);
}

/** Keeps scroll and selection when a tab moves to another group and gets a new id. */
export function moveViewState(project: string | null, fromId: string, toId: string) {
  if (fromId === toId) return;
  const fromKey = viewKey(project, fromId);
  const state = viewStates.get(fromKey);
  viewStates.delete(fromKey);
  if (state) viewStates.set(viewKey(project, toId), state);
}

export function dropViewState(project: string | null, id: string) {
  viewStates.delete(viewKey(project, id));
}
