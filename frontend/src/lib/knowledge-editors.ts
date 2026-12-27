/** Offsets are positions in the note's Markdown text. */
export type NoteRange = { start: number; end: number };

/** One editing surface of a Knowledge pane: the Source editor or the Live Preview block. */
export type KnowledgeEditorHandle = {
  path: string;
  focused: () => boolean;
  /** Null when nothing is selected. */
  selection: () => NoteRange | null;
  /** Null when the surface has no caret, such as Live Preview with no block open. */
  caret: () => number | null;
  /** Replaces the range as one undo step. */
  replaceRange: (range: NoteRange, text: string) => void;
};

const panes = new Map<string, Set<KnowledgeEditorHandle>>();
const watchers = new Set<() => void>();
let version = 0;

/** Editors call this when their selection or caret moves. */
export function knowledgeSelectionChanged() {
  version += 1;
  for (const run of [...watchers]) run();
}

export function watchKnowledgeSelection(run: () => void) {
  watchers.add(run);
  return () => { watchers.delete(run); };
}

export function knowledgeSelectionVersion() {
  return version;
}

export function registerKnowledgeEditor(paneId: string, handle: KnowledgeEditorHandle) {
  const handles = panes.get(paneId) ?? new Set();
  handles.add(handle);
  panes.set(paneId, handles);
  knowledgeSelectionChanged();
  return () => {
    handles.delete(handle);
    if (!handles.size && panes.get(paneId) === handles) panes.delete(paneId);
    knowledgeSelectionChanged();
  };
}

/**
 * The surface to act on in one pane. Other editors in the app are never returned.
 * Focus has often moved to a menu or dialog by now, so a selection or caret also counts.
 */
export function knowledgeEditor(paneId: string, path: string) {
  const handles = [...panes.get(paneId) ?? []].filter(handle => handle.path === path);
  return handles.find(handle => handle.focused())
    ?? handles.find(handle => handle.selection())
    ?? handles.find(handle => handle.caret() !== null)
    ?? handles[0]
    ?? null;
}

/** The smallest replacement that turns `before` into `after`, so an editor keeps its undo history and caret. */
export function changedRange(before: string, after: string): NoteRange & { text: string } {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) start += 1;
  let tail = 0;
  while (tail < shortest - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return { start, end: before.length - tail, text: after.slice(start, after.length - tail) };
}

export function lineAt(text: string, offset: number) {
  let line = 1;
  for (let index = text.indexOf("\n"); index >= 0 && index < offset; index = text.indexOf("\n", index + 1)) line += 1;
  return line;
}

/** Where `text` occurs, or null when it is missing or appears more than once. */
export function onlyOccurrence(source: string, text: string): NoteRange | null {
  if (!text) return null;
  const start = source.indexOf(text);
  if (start < 0 || source.indexOf(text, start + 1) >= 0) return null;
  return { start, end: start + text.length };
}
