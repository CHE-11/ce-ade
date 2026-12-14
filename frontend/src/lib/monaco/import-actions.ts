import type { editor, IRange, languages } from "monaco-editor";
import { relativeImport } from "../import-path";
import { relativeTo } from "../paths";
import { workspaceProjects } from "../stores/projects";
import { indexedFiles } from "../workbench-client";
import { monaco } from "./setup";

export const fixAllPaths = "quickfix.ceImport.all";

export function missingPath(model: editor.ITextModel, marker: editor.IMarker) {
  const code = typeof marker.code === "object" ? marker.code.value : marker.code;
  if (code !== "2307" && code !== "2792") return null;
  return /^(['"`])(\.{1,2}\/[^?\\]+)\1$/.exec(model.getValueInRange(marker))?.[2] ?? null;
}

export function touchesImport(model: editor.ITextModel, marker: editor.IMarker, range: IRange) {
  if (missingPath(model, marker)) {
    return range.startLineNumber <= marker.endLineNumber && range.endLineNumber >= marker.startLineNumber;
  }
  return monaco.Range.areIntersectingOrTouching(marker, range);
}

function replacements(from: string, files: string[], specifier: string) {
  const suffix = specifier.replace(/^(?:\.{1,2}\/)+/, "");
  const explicit = /\.(?:[cm]?[jt]sx?|json)$/.test(suffix);
  const matches = new Set<string>();
  for (const file of files) {
    if (file === from || !/\.(?:[cm]?[jt]sx?|json)$/.test(file)) continue;
    const target = explicit ? file : file.replace(/(?:\.d)?\.[jt]sx?$/, "").replace(/\/index$/, "");
    if (target !== suffix && !target.endsWith("/" + suffix)) continue;
    const path = relativeImport(from, target);
    if (path !== specifier) matches.add(path);
  }
  return [...matches];
}

export function registerImportActions(projectFor: (model: editor.ITextModel) => string | undefined) {
  const provider: languages.CodeActionProvider = {
    async provideCodeActions(model, range, context, token) {
      const project = projectFor(model);
      if (!project) return;
      const roots = workspaceProjects(project)?.map((item) => item.path) ?? [project];
      const root = roots.find((path) => relativeTo(path, model.uri.fsPath) !== null);
      if (!root) return;
      const from = relativeTo(root, model.uri.fsPath);
      if (!from) return;
      const broken = new Map<number, { marker: editor.IMarker; specifier: string }>();
      for (const marker of monaco.editor.getModelMarkers({ resource: model.uri })) {
        const specifier = missingPath(model, marker);
        if (specifier) broken.set(model.getOffsetAt(monaco.Range.getStartPosition(marker)), { marker, specifier });
      }
      const all = context.only === fixAllPaths;
      const imports = [...broken.values()];
      if (!imports.length || (!all && !imports.some(({ marker }) => touchesImport(model, marker, range)))) return;
      const versionId = model.getVersionId();
      const files = await indexedFiles(root);
      if (token.isCancellationRequested || model.isDisposed() || versionId !== model.getVersionId()) return;
      const actions: languages.CodeAction[] = [];
      const edits: languages.IWorkspaceTextEdit[] = [];
      for (const { marker, specifier } of imports) {
        const paths = replacements(from, files, specifier);
        const literal = new monaco.Range(marker.startLineNumber, marker.startColumn + 1, marker.endLineNumber, marker.endColumn - 1);
        for (const text of paths) {
          const edit = { resource: model.uri, versionId, textEdit: { range: literal, text } };
          if (paths.length === 1) edits.push(edit);
          if (!all && touchesImport(model, marker, range)) {
            actions.push({ title: `Add Import from '${text}'`, kind: "quickfix.ceImport", diagnostics: [marker], edit: { edits: [edit] } });
          }
        }
      }
      if (edits.length && imports.length > 1) {
        actions.push({ title: "Add All Missing Imports", kind: fixAllPaths, edit: { edits } });
      }
      return { actions, dispose() {} };
    },
  };
  for (const language of ["typescript", "javascript"]) {
    monaco.languages.registerCodeActionProvider(language, provider, { providedCodeActionKinds: ["quickfix.ceImport"] });
  }
}
