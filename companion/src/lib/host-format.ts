type Point = { line: number; character: number };
type Edit = { range: { start: Point; end: Point }; newText: string };

// LSP positions and JavaScript string indices are both UTF-16. Never split
// a surrogate pair or let a range extend into a following line.
export function formattedDraft(text: string, edits: Edit[]) {
  const invalid = () => { throw Error("Invalid host formatter result."); };
  if (!Array.isArray(edits) || edits.length > 4096) invalid();
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  function offset(point: Point) {
    const { line, character } = point ?? {};
    if (!Number.isSafeInteger(line) || !Number.isSafeInteger(character) || character < 0 ||
      line < 0 || line >= starts.length) invalid();
    const index = starts[line] + character;
    let end = line + 1 === starts.length ? text.length : starts[line + 1] - 1;
    if (text[end - 1] === "\r") end--;
    if (index > end || /[\uDC00-\uDFFF]/.test(text[index] ?? "")) invalid();
    return index;
  }
  const ranges = edits.map(({ range, newText }) => {
    if (typeof newText !== "string" || newText.includes("\0")) invalid();
    return { start: offset(range.start), end: offset(range.end), newText };
  }).sort((a,b) => a.start - b.start || a.end - b.end);
  let previous = 0;
  const parts = [];
  for (const edit of ranges) {
    if (edit.start < previous || edit.end < edit.start) invalid();
    parts.push(text.slice(previous, edit.start), edit.newText);
    previous = edit.end;
  }
  const draft = parts.join("") + text.slice(previous);
  if (new TextEncoder().encode(draft).length > 160 * 1024) invalid();
  return draft;
}

export type Inspection = { items?: { line: number; label: string }[]; edits?: Edit[] };
