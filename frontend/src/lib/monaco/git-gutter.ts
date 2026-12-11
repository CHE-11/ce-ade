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

/** Line marks for `current` against `base`, cheap enough to run while typing. */
export function gutterMarks(base: string, current: string): Mark[] {
  return gutterMarksFrom(lines(base), current);
}

function gutterMarksFrom(a: string[], current: string): Mark[] {
  const b = lines(current);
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
  private version = -1;
  private collection: monaco.editor.IEditorDecorationsCollection;
  private timer: number | undefined;
  private listener: monaco.IDisposable;

  constructor(private editor: monaco.editor.IStandaloneCodeEditor) {
    this.collection = editor.createDecorationsCollection();
    this.listener = editor.onDidChangeModelContent(() => this.schedule());
  }

  setBase(base: string | null) {
    this.base = base === null ? null : lines(base);
    this.version = -1;
    this.render();
  }

  private schedule() {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.render(), 250);
  }

  private render() {
    const model = this.editor.getModel();
    if (!model || this.base === null) {
      this.collection.clear();
      this.version = -1;
      return;
    }
    const version = model.getVersionId();
    if (version === this.version) return;
    this.version = version;
    const marks = gutterMarksFrom(this.base, model.getValue());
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
