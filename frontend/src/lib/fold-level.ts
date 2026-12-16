import type { editor } from "monaco-editor";

export const foldLevels = [0, 1, 2, 3, 4, 5, 6, 7];
export const foldCommands = foldLevels.map(level => ({
  id: level ? `fold-level.foldLevel${level}` : "fold-level.unfoldAll",
  label: level ? `Fold Level ${level}` : "Unfold All",
  group: "View" as const,
  binding: "",
  level,
}));

export function visibleLevels(configured: number[]) {
  const visible = foldLevels.filter(level => configured.includes(level));
  return visible.length ? visible : foldLevels;
}

const folding = new WeakSet<editor.ICodeEditor>();

export async function applyFoldLevel(view: editor.ICodeEditor | null, level: number, deeper: boolean) {
  if (!view || folding.has(view)) return;
  const model = view.getModel();
  const ranges = view.getVisibleRanges();
  const selections = view.getSelections();
  if (!model || !ranges.length || !selections?.length) return;
  const center = Math.round((ranges[0].startLineNumber + ranges[ranges.length - 1].endLineNumber) / 2);
  folding.add(view);
  try {
    // Monaco skips regions containing a selection. Park the caret while applying levels.
    view.setPosition(model.getFullModelRange().getEndPosition());
    await view.getAction("editor.unfoldAll")?.run();
    for (let depth = deeper ? 7 : level; level && depth >= level; depth--) {
      if (view.getModel() !== model) return;
      await view.getAction(`editor.foldLevel${depth}`)?.run();
    }
  } finally {
    folding.delete(view);
    if (!model.isDisposed() && view.getModel() === model) {
      view.setSelections(selections);
      view.revealLineInCenter(center);
      view.focus();
    }
  }
}
