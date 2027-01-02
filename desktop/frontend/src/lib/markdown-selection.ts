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

// Recognize a leading YAML mapping, not an ordinary pair of Markdown rules.
// Keep the original spelling and offsets: values can contain Markdown or HTML.
export function markdownFrontMatter(source: string) {
  const match = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)(\r?\n(?:---|\.\.\.)[ \t]*)(?=\r?\n|$)/.exec(source);
  if (!match) return;
  const [block, prefix, yaml, suffix] = match;
  const keyPattern = /^(?:[\p{L}\p{N}_.-][\p{L}\p{N}_. -]*|"[^"\n]+"|'[^'\n]+'):(?:[ \t]|$)/u;
  const lines = yaml.split("\n");
  const first = lines.find(line => !/^\s*(?:#|$)/.test(line));
  if (!first || !keyPattern.test(first.trimEnd())) return;

  let offset = prefix.length;
  const rows = lines.map(line => {
    const start = offset;
    offset += line.length + 1;
    const text = line.replace(/\r$/, "");
    const key = keyPattern.exec(text)?.[0] ?? "";
    return { start, key, value: text.slice(key.length) };
  });
  // Blank lines keep headings, folds and edit ranges on their Monaco lines.
  const last = rows.length + 2;
  const body = "\n".repeat(last - 1) + source.slice(block.length);
  return { prefix, suffix, rows, last, body };
}

// The rendered block already supplies the marker or frame. Keep its exact
// spelling in the model while the caret is inside the visible content.
export function blockMarkers(tag: string, text: string) {
  let prefix = "", suffix = "";
  if (/^H[1-6]$/.test(tag)) {
    prefix = text.match(/^ {0,3}#{1,6}[ \t]+/)?.[0] ?? "";
    suffix = prefix ? text.slice(prefix.length).match(/[ \t]+#+[ \t]*$/)?.[0] ?? ""
      : text.match(/\n {0,3}(?:=+|-+)[ \t]*$/)?.[0] ?? "";
  } else if (tag === "LI") {
    prefix = text.match(/^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/)?.[0] ?? "";
  } else if (tag === "BLOCKQUOTE") {
    prefix = text.match(/^ {0,3}>[ \t]?/)?.[0] ?? "";
  } else if (tag === "PRE") {
    const header = markdownFrontMatter(text);
    if (header) return { prefix: header.prefix, suffix: header.suffix };
    const fence = text.match(/^ {0,3}(`{3,}|~{3,})[^\n]*\n/);
    if (fence) {
      prefix = fence[0];
      const close = text.slice(prefix.length).match(/(?:^|\n) {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close?.[1].startsWith(fence[1])) {
        // Adjacent fences share a newline. Expose the raw block rather than
        // putting new text on the closing fence's line.
        if (close[0].startsWith("\n")) suffix = close[0];
        else prefix = "";
      }
    }
  }
  return { prefix, suffix };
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
