import type { editor } from "monaco-editor";
import { diffLines } from "../line-diff";
import { monaco } from "./setup";

type Mark = { line: number; kind: "added" | "modified" | "deleted" };

const MAX_MIDDLE_LINES = 4000;

function lines(text: string) {
  if (text.length === 0) return [];
  const split = text.replaceAll("\r\n", "\n").split("\n");
  if (split.at(-1) === "") split.pop();
  return split;
}

function applyChange(current: string[], change: editor.IModelContentChange): string[] | null {
  const start = change.range.startLineNumber - 1;
  const end = change.range.endLineNumber - 1;
  if (start < 0 || end < start) return null;
  if (current.length === 0) {
    if (start !== 0 || end !== 0 || change.range.startColumn !== 1 || change.range.endColumn !== 1) return null;
    return lines(change.text);
  }
  if (start >= current.length || end >= current.length) return null;
  const startCol = change.range.startColumn - 1;
  const endCol = change.range.endColumn - 1;
  if (startCol < 0 || endCol < 0 || startCol > current[start].length || endCol > current[end].length) return null;
  const prefix = current[start].slice(0, startCol);
  const suffix = current[end].slice(endCol);
  const inserted = change.text.replaceAll("\r\n", "\n").split("\n");
  const next = current.slice(0, start);
  if (inserted.length === 1) next.push(prefix + inserted[0] + suffix);
  else {
    next.push(prefix + inserted[0]);
    for (let index = 1; index < inserted.length - 1; index += 1) next.push(inserted[index]);
    next.push(inserted[inserted.length - 1] + suffix);
  }
  next.push(...current.slice(end + 1));
  if (next.length > 0 && next.at(-1) === "") next.pop();
  return next;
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

  const rows = diffLines(`${a.slice(start, endA).join("\n")}\n`, `${b.slice(start, endB).join("\n")}\n`);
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

const OPTIONS: Record<Mark["kind"], monaco.editor.IModelDecorationOptions> = {
  added: {
    linesDecorationsClassName: "git-gutter git-gutter-added",
    overviewRuler: { color: "#3fb95080", position: monaco.editor.OverviewRulerLane.Left },
  },
  modified: {
    linesDecorationsClassName: "git-gutter git-gutter-modified",
    overviewRuler: { color: "#4493f880", position: monaco.editor.OverviewRulerLane.Left },
  },
  deleted: {
    linesDecorationsClassName: "git-gutter git-gutter-deleted",
    overviewRuler: { color: "#f8514980", position: monaco.editor.OverviewRulerLane.Left },
  },
};

/** Shows added, changed and deleted lines against the committed version of the file. */
export class GitGutter {
  private base: string[] | null = null;
  private current: string[] | null = null;
  private version = -1;
  private collection: monaco.editor.IEditorDecorationsCollection;
  private timer: number | undefined;
  private listener: monaco.IDisposable;

  constructor(private editor: monaco.editor.IStandaloneCodeEditor) {
    this.collection = editor.createDecorationsCollection();
    this.listener = editor.onDidChangeModelContent((event) => this.schedule(event));
  }

  setBase(base: string | null) {
    this.base = base === null ? null : lines(base);
    this.current = null;
    this.version = -1;
    this.render();
  }

  private schedule(event?: editor.IModelContentChangedEvent) {
    const model = this.editor.getModel();
    if (model && this.current && event && !event.isFlush && !event.isUndoing && !event.isRedoing) {
      let next: string[] | null = this.current;
      for (const change of event.changes) {
        next = next ? applyChange(next, change) : null;
        if (!next) break;
      }
      this.current = next;
    } else if (event) {
      this.current = null;
    }
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.render(), 250);
  }

  private render() {
    const model = this.editor.getModel();
    if (!model || this.base === null) {
      this.collection.clear();
      this.current = null;
      this.version = -1;
      return;
    }
    const version = model.getVersionId();
    if (version === this.version) return;
    this.version = version;
    if (!this.current) this.current = lines(model.getValue());
    const marks = gutterMarksFrom(this.base, this.current);
    this.collection.set(
      marks.map((mark) => ({
        range: new monaco.Range(mark.line, 1, mark.line, 1),
        options: OPTIONS[mark.kind],
      })),
    );
  }

  dispose() {
    window.clearTimeout(this.timer);
    this.listener.dispose();
    this.collection.clear();
  }
}
