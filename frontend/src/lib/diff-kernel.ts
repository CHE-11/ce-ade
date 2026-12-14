import { diffLines } from "./line-diff";

const CONTEXT = 2;
const CHANGE_LIMIT = 120;

type ViewLine = {
  key: string;
  kind: "same" | "added" | "removed" | "gap";
  text: string;
  line: number | null;
};

export function fileChangeView(oldText: string, newText: string) {
  const rows = diffLines(oldText, newText, false);
  let added = 0;
  let removed = 0;
  const changeIndexes: number[] = [];
  rows.forEach((row, index) => {
    if (row.kind === "added") {
      added += 1;
      changeIndexes.push(index);
    } else if (row.kind === "removed") {
      removed += 1;
      changeIndexes.push(index);
    } else if (row.kind === "changed") {
      added += 1;
      removed += 1;
      changeIndexes.push(index);
    }
  });

  const keep = new Set<number>();
  for (const index of changeIndexes) {
    const start = Math.max(0, index - CONTEXT);
    const end = Math.min(rows.length - 1, index + CONTEXT);
    for (let cursor = start; cursor <= end; cursor += 1) keep.add(cursor);
  }

  const lines: ViewLine[] = [];
  let shown = 0;
  let hidden = 0;
  let previous: number | null = null;
  let capped = false;

  const emitChange = (kind: "added" | "removed", text: string, line: number | null, key: string) => {
    if (shown >= CHANGE_LIMIT) {
      hidden += 1;
      capped = true;
      return;
    }
    shown += 1;
    lines.push({ key, kind, text, line });
  };

  rows.forEach((row, index) => {
    if (!keep.has(index)) return;
    if (capped) {
      if (row.kind === "changed") hidden += 2;
      else if (row.kind !== "same") hidden += 1;
      return;
    }
    const start = lines.length;
    if (previous !== null && index > previous + 1) {
      lines.push({ key: `gap-${index}`, kind: "gap", text: "", line: null });
    }
    if (row.kind === "same") {
      lines.push({
        key: `same-${index}`,
        kind: "same",
        text: row.stash ?? row.remote ?? "",
        line: row.stashLine ?? row.remoteLine,
      });
    } else {
      if (row.kind === "removed" || row.kind === "changed") {
        emitChange("removed", row.remote ?? "", row.remoteLine, `old-${index}`);
      }
      if (row.kind === "added" || row.kind === "changed") {
        emitChange("added", row.stash ?? "", row.stashLine, `new-${index}`);
      }
    }
    if (lines.length === start + 1 && lines[start]?.kind === "gap") lines.pop();
    if (lines.length > start) previous = index;
  });

  return { added, removed, lines, hidden };
}

export type Mark = { line: number; kind: "added" | "modified" | "deleted" };

const MAX_MIDDLE_LINES = 4000;

function lines(text: string) {
  if (text.length === 0) return [];
  const split = text.replaceAll("\r\n", "\n").split("\n");
  if (split.at(-1) === "") split.pop();
  return split;
}

/** Line marks for `current` against `base`, cheap enough to run while typing. */
export function gutterMarks(base: string, current: string): Mark[] {
  return gutterMarksFrom(lines(base), lines(current));
}

function gutterMarksFrom(a: string[], b: string[]): Mark[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  if (start === endA && start === endB) return [];
  if (start === endA) {
    return Array.from({ length: endB - start }, (_, index) => ({ line: start + index + 1, kind: "added" as const }));
  }
  if (start === endB) return [{ line: Math.max(1, start), kind: "deleted" }];
  if (endA - start + (endB - start) > MAX_MIDDLE_LINES) {
    return Array.from({ length: endB - start }, (_, index) => ({ line: start + index + 1, kind: "modified" as const }));
  }

  const rows = diffLines(`${a.slice(start, endA).join("\n")}\n`, `${b.slice(start, endB).join("\n")}\n`, false);
  const marks: Mark[] = [];
  let lastLine = start;
  for (const row of rows) {
    if (row.stashLine !== null) lastLine = start + row.stashLine;
    if (row.kind === "added" && row.stashLine !== null) marks.push({ line: start + row.stashLine, kind: "added" });
    else if (row.kind === "changed" && row.stashLine !== null) marks.push({ line: start + row.stashLine, kind: "modified" });
    else if (row.kind === "removed") marks.push({ line: Math.max(1, lastLine), kind: "deleted" });
  }
  return marks;
}

