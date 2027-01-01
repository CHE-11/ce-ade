import type { CancellationToken, editor, IPosition, languages } from "monaco-editor";
import { modelForUri } from "../lsp/convert";
import { ensureModel } from "../lsp/workspace-edit";
import { joinPath } from "../paths";
import { indexedFiles, readTextFile } from "../workbench-client";
import { resolveProjectLocation } from "./import-actions";
import { monaco } from "./setup";

type Definition = { fileName: string; textSpan: { start: number; length: number }; kind: string };

function location(model: editor.ITextModel, span: Definition["textSpan"]) {
  const range = monaco.Range.fromPositions(model.getPositionAt(span.start), model.getPositionAt(span.start + span.length));
  return { uri: model.uri, range };
}

export async function scriptDefinition(project: string | undefined, model: editor.ITextModel, position: IPosition,
  token: CancellationToken): Promise<languages.Location[]> {
  const version = model.getVersionId();
  const cancelled = () => token.isCancellationRequested || model.isDisposed() || model.getVersionId() !== version;
  const offset = model.getOffsetAt(position);
  const getWorker = model.getLanguageId() === "typescript" ? monaco.typescript.getTypeScriptWorker : monaco.typescript.getJavaScriptWorker;
  const worker = await (await getWorker())(model.uri);
  const definitions: readonly Definition[] = await worker.getDefinitionAtPosition(model.uri.toString(), offset) ?? [];
  if (cancelled()) return [];
  const known = definitions.flatMap(def => {
    const target = modelForUri(def.fileName);
    return target ? [location(target, def.textSpan)] : [];
  });
  // The worker reports the local import binding if it hasn't seen the imported module.
  if (!project || (known.length && !definitions.some(def => def.kind === "alias"))) return known;
  const source = resolveProjectLocation(project, model);
  if (!source || !model.getWordAtPosition(position)) return known;
  const { root, from } = source;
  const uriFor = (path: string) => monaco.Uri.file(joinPath(root, path)).toString();
  const { importedDefinition } = await import("./imported-definition");
  if (cancelled()) return [];
  const result = await importedDefinition(from, model.getValue(), offset, () => indexedFiles(root), async path => {
    if (cancelled()) return;
    const open = modelForUri(uriFor(path));
    if (open) return open.getValue();
    const file = await readTextFile(root, path);
    if (!file.tooLarge && !file.binary) return file.text;
  }).catch(() => undefined);
  if (!result || cancelled()) return known;
  const target = await ensureModel(project, uriFor(result.path));
  return target && !cancelled() ? [location(target, result.span)] : known;
}
