export type TextSpan = { start: number; end: number };

// Textarea and parser offsets use LF, even for a CRLF Monaco model.
export function selectionWindow(source: string, anchor: number, focus: number, span?: TextSpan) {
  const left = Math.min(anchor, focus);
  const right = Math.max(anchor, focus);
  const next = source.indexOf("\n", right);
  const start = Math.min(span?.start ?? left, left === 0 ? 0 : source.lastIndexOf("\n", left - 1) + 1);
  const end = Math.max(span?.end ?? right, next < 0 ? source.length : next);
  return { start, end, caret: left - start, selectionEnd: right - start, backward: anchor > focus };
}

// Extend only when a native textarea selection would stop at a block edge.
export function extendSelection(source: string, span: TextSpan, focus: number, key: string, mod: boolean) {
  if (mod && key === "Home") return 0;
  if (mod && key === "End") return source.length;
  if (focus === span.start && span.start > 0 && key === "ArrowLeft") return span.start - 1;
  if (focus === span.end && span.end < source.length && key === "ArrowRight") return span.end + 1;
  if (key === "ArrowUp" && span.start > 0 && !source.slice(span.start, focus).includes("\n")) {
    const end = span.start - 1;
    const start = end === 0 ? 0 : source.lastIndexOf("\n", end - 1) + 1;
    return Math.min(end, start + focus - span.start);
  }
  if (key === "ArrowDown" && span.end < source.length && !source.slice(focus, span.end).includes("\n")) {
    const start = span.end + 1;
    const end = source.indexOf("\n", start);
    const column = focus - (focus === 0 ? 0 : source.lastIndexOf("\n", focus - 1) + 1);
    return Math.min(end < 0 ? source.length : end, start + column);
  }
  return null;
}

export function textOffset(source: string, span: TextSpan, text: string, offset: number, hint?: number) {
  const start = Math.max(span.start, hint ?? span.start);
  const raw = source.slice(start, span.end);
  const match = raw.indexOf(text.replace(/\n$/, ""));
  return Math.min(span.end, start + Math.max(0, match) + offset);
}
