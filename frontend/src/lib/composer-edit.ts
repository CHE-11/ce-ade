export type SavedEdit =
  | { kind: "input"; element: HTMLInputElement | HTMLTextAreaElement; start: number; end: number }
  | { kind: "editor"; element: HTMLElement; range: Range | null };

export function fieldOf(target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement>("input, textarea, [contenteditable='true']");
}

export function captureEdit(target: EventTarget | null): SavedEdit | null {
  const field = fieldOf(target);
  if (!field) return null;
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    return { kind: "input", element: field, start: field.selectionStart ?? 0, end: field.selectionEnd ?? 0 };
  }
  const selection = window.getSelection();
  const range = selection && selection.rangeCount > 0 && field.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null;
  return { kind: "editor", element: field, range };
}

export function editHasSelection(edit: SavedEdit | null) {
  if (!edit) return false;
  if (edit.kind === "input") return edit.start !== edit.end;
  return Boolean(edit.range && !edit.range.collapsed);
}

export function restoreEdit(edit: SavedEdit | null) {
  if (!edit) return;
  edit.element.focus();
  if (edit.kind === "input") {
    edit.element.setSelectionRange(edit.start, edit.end);
    return;
  }
  if (!edit.range) return;
  const selection = window.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(edit.range);
}
