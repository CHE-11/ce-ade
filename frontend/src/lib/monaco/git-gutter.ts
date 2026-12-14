import { requestDiff } from "../diff-jobs";
import type { Mark } from "../diff-kernel";
import { monaco } from "./setup";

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
  private base: string | null = null;
  private cancel?: () => void;
  private version = -1;
  private collection: monaco.editor.IEditorDecorationsCollection;
  private timer: number | undefined;
  private listener: monaco.IDisposable;

  constructor(private editor: monaco.editor.IStandaloneCodeEditor) {
    this.collection = editor.createDecorationsCollection();
    this.listener = editor.onDidChangeModelContent(() => this.schedule());
  }

  setBase(base: string | null) {
    window.clearTimeout(this.timer);
    this.cancel?.();
    this.base = base;
    this.version = -1;
    this.render();
  }

  private schedule() {
    this.cancel?.();
    window.clearTimeout(this.timer);
    if (this.base === null) return;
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
    this.cancel = requestDiff("gutter", this.base, model.getValue(), marks => {
      if (this.editor.getModel() !== model || model.getVersionId() !== version) return;
      this.collection.set(marks.map(mark => ({
        range: new monaco.Range(mark.line, 1, mark.line, 1),
        options: OPTIONS[mark.kind],
      })));
    }, () => this.collection.clear());
  }

  dispose() {
    this.cancel?.();
    window.clearTimeout(this.timer);
    this.listener.dispose();
    this.collection.clear();
  }
}
