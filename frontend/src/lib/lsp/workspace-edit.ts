import type { editor, languages } from "monaco-editor";
import type { LspTextEdit, LspWorkspaceEdit } from "../../../../types/lsp";
import { loadDocument } from "../monaco/documents";
import { editorPathForFile } from "../stores/projects";
import { canonicalUri, modelForUri, toRange } from "./convert";

/** A project file the server named, loaded as a model so Monaco can edit or preview it. */
export async function ensureModel(project: string, uri: string): Promise<editor.ITextModel | null> {
  const existing = modelForUri(uri);
  if (existing) return existing;
  const target = canonicalUri(uri);
  if (target.scheme !== "file") return null;
  const path = editorPathForFile(project, target.fsPath);
  if (path === null || path === "") return null;
  return loadDocument(project, path);
}

export async function ensureModels(project: string, uris: string[]) {
  const unique = [...new Set(uris)].slice(0, 50);
  await Promise.all(unique.map((uri) => ensureModel(project, uri).catch(() => null)));
}

function editsByUri(edit: LspWorkspaceEdit) {
  const groups: [string, LspTextEdit[]][] = [];
  if (edit.documentChanges) {
    for (const change of edit.documentChanges) {
      if ("textDocument" in change) groups.push([change.textDocument.uri, change.edits]);
    }
  } else if (edit.changes) {
    groups.push(...Object.entries(edit.changes));
  }
  return groups;
}

/** Converts a server edit for Monaco. Files outside the project are left out. */
export async function toWorkspaceEdit(project: string, edit: LspWorkspaceEdit | null | undefined): Promise<languages.WorkspaceEdit> {
  if (!edit) return { edits: [] };
  const edits: languages.IWorkspaceTextEdit[] = [];
  for (const [uri, items] of editsByUri(edit)) {
    const model = await ensureModel(project, uri);
    if (!model) continue;
    for (const item of items) {
      edits.push({ resource: model.uri, textEdit: { range: toRange(item.range), text: item.newText }, versionId: undefined });
    }
  }
  return { edits };
}

/** Applies a `workspace/applyEdit` request. Each file gets one undo step and is left unsaved. */
export async function applyWorkspaceEdit(project: string, edit: LspWorkspaceEdit): Promise<boolean> {
  const groups = editsByUri(edit);
  if (!groups.length) return edit.documentChanges === undefined && edit.changes === undefined ? false : true;
  for (const [uri, items] of groups) {
    const model = await ensureModel(project, uri);
    if (!model) return false;
    model.pushStackElement();
    model.pushEditOperations(
      [],
      items.map((item) => ({ range: toRange(item.range), text: item.newText })),
      () => null,
    );
    model.pushStackElement();
  }
  return true;
}
