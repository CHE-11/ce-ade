import type { editor, Position } from "monaco-editor";
import { relativeImport } from "./import-path";
import { isMarkdownDocument } from "./markdown-links";
import { monaco } from "./monaco/setup";
import { registerMarkdownDrop } from "./path-drag";
import { fileName, isImagePath } from "./paths";
import { dismissToast, showToast } from "./stores/toasts";
import { messageOf } from "./tree";
import { fileLocation, markdownDropPath } from "./workbench-client";

export function markdownReference(document: string, target: string) {
  const label = fileName(target).replace(/[\\[\]`*_~<>&|]/g, "\\$&");
  const url = relativeImport(document.replaceAll("\\", "/"), target).split("/")
    .map(part => encodeURIComponent(part).replaceAll("(", "%28").replaceAll(")", "%29")).join("/");
  return `${isImagePath(target) ? "!" : ""}[${label}](${url})`;
}

/** Keep the insertion point attached to this model while native copies are in flight. */
export function installMarkdownDrop(
  host: HTMLElement,
  model: editor.ITextModel,
  location: ReturnType<typeof fileLocation>,
  locate: (x: number, y: number) => { at: Position; before?: string; after?: string } | null,
  insert: (at: Position, text: string) => void,
) {
  let active = true;
  const detach = registerMarkdownDrop(host, async ({ paths, x, y }) => {
    if (model.isDisposed()) return;
    const point = locate(x, y);
    if (!point) return;
    const [marker] = model.deltaDecorations([], [{
      range: monaco.Range.fromPositions(point.at),
      options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
    }]);
    let notice: string | undefined;
    const timer = window.setTimeout(() => {
      if (active) notice = showToast({ message: "Adding Markdown references…", duration: null });
    }, 500);
    try {
      const references: string[] = [];
      const errors: string[] = [];
      for (const path of paths) {
        if (!active || model.isDisposed()) return;
        try {
          const target = await markdownDropPath(location.project, location.path, path);
          references.push(markdownReference(location.path, target));
        } catch (error) {
          errors.push(`${fileName(path)}: ${messageOf(error)}`);
        }
      }
      if (!active || model.isDisposed()) return;
      const at = model.getDecorationRange(marker)?.getStartPosition();
      if (at && references.length) insert(at, (point.before ?? "") + references.join("\n") + (point.after ?? ""));
      if (errors.length) showToast({ tone: "error", title: "Could not add Markdown references", message: errors.join("\n") });
    } finally {
      window.clearTimeout(timer);
      if (notice) dismissToast(notice);
      if (!model.isDisposed()) model.deltaDecorations([marker], []);
    }
  });
  return () => {
    active = false;
    detach();
  };
}

export function installMarkdownEditorDrop(instance: editor.IStandaloneCodeEditor, project: string, path: string) {
  const model = instance.getModel();
  const host = instance.getDomNode();
  if (!host || !model || !isMarkdownDocument(path, model.getLanguageId())) return;
  const writable = () => instance.getModel() === model && !instance.getOption(monaco.editor.EditorOption.readOnly);
  return installMarkdownDrop(host, model, fileLocation(project, path), (x, y) => {
    if (!writable()) return null;
    const at = instance.getTargetAtClientPoint(x, y)?.position ?? instance.getPosition();
    instance.focus();
    return at && { at };
  }, (at, text) => {
    if (!writable()) return;
    instance.pushUndoStop();
    instance.executeEdits("ce-ade.markdownDrop", [{ range: monaco.Range.fromPositions(at), text }],
      edits => [monaco.Selection.fromPositions(edits[0].range.getEndPosition())]);
    instance.pushUndoStop();
  });
}
