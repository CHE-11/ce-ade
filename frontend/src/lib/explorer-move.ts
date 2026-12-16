import { documentModel, documentsChangedOnDisk, renameDocument } from "./monaco/documents";
import type { MoveRequest } from "./move-imports";
import { joinPath, relativeTo, sameProject } from "./paths";
import { useEditor } from "./stores/editor";
import { workspaceProjects } from "./stores/projects";
import { moveSources, renameProjectPath, type ImportUpdate } from "./workbench-client";

function planMove(request: MoveRequest) {
  return new Promise<ImportUpdate[]>((resolve, reject) => {
    const worker = new Worker(new URL("./move-imports.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event) => {
      worker.terminate();
      resolve(event.data);
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || "Could not calculate import updates."));
    };
    worker.postMessage(request);
  });
}

let moving = false;

/** One move at a time so a second drop cannot plan against a half-moved tree. */
export async function moveExplorerPath(project: string, from: string, to: string, replace = false) {
  if (moving) throw new Error("Wait for the current move to finish.");
  const workspace = useEditor.getState().project;
  if (!workspace) throw new Error("The project has closed.");
  const multi = !sameProject(workspace, project);
  if (multi && !workspaceProjects(workspace)?.some((root) => sameProject(root.path, project))) {
    throw new Error("The project changed before the move.");
  }
  const editorPath = (path: string) => multi ? joinPath(project, path) : path;
  moving = true;
  try {
    const { files, sources } = await moveSources(project, from);
    if (workspace !== useEditor.getState().project) throw new Error("The project changed before the move.");
    const documents = new Map(sources);
    if (replace) documents.delete(to);
    const unsaved = new Map<string, string>();
    for (const doc of Object.values(useEditor.getState().docs)) {
      if (!doc.dirty) continue;
      const path = multi ? relativeTo(project, doc.path) : doc.path;
      if (!path || !/\.[cm]?[jt]sx?$/.test(path)) continue;
      const model = documentModel(workspace, doc.path);
      if (!model) continue;
      const text = model.getValue();
      unsaved.set(path, text);
      documents.set(path, text);
    }
    const updates = documents.size ? await planMove({ files, sources: [...documents], from, to }) : [];
    const editor = useEditor.getState();
    if (workspace !== editor.project) throw new Error("The project changed before the move.");
    for (const doc of Object.values(editor.docs)) {
      const path = multi ? relativeTo(project, doc.path) : doc.path;
      if (!path) continue;
      if ((path === to || path.startsWith(to + "/")) && !sameProject(from, to)) {
        throw new Error(`Close the existing tab for ${path} before moving here.`);
      }
      if (doc.dirty && /\.[cm]?[jt]sx?$/.test(path) && documentModel(workspace, doc.path)?.getValue() !== unsaved.get(path)) {
        throw new Error(`${path} changed while preparing the move. Try again.`);
      }
    }
    for (const path of unsaved.keys()) {
      if (!editor.docs[editorPath(path)]?.dirty) throw new Error(`${path} was saved or closed. Try the move again.`);
    }
    const saved = updates.filter(({ path }) => !unsaved.has(path));
    await renameProjectPath(project, from, to, saved, replace);
    if (workspace !== useEditor.getState().project) return;
    const skipped = [];
    for (const { path, before, after } of updates) {
      if (!unsaved.has(path)) continue;
      const model = documentModel(workspace, editorPath(path));
      if (!model || model.getValue() !== before) {
        skipped.push(path);
        continue;
      }
      model.pushStackElement();
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: after }], () => null);
      model.pushStackElement();
    }
    editor.renamePath(editorPath(from), editorPath(to));
    await renameDocument(workspace, editorPath(from), editorPath(to));
    if (workspace !== useEditor.getState().project) return;
    await documentsChangedOnDisk(workspace, [editorPath(from), editorPath(to), ...saved.map(({ path }) => editorPath(path))]);
    if (skipped.length) throw new Error(`Moved to ${to}. Check imports in files edited during the move: ${skipped.join(", ")}.`);
  } finally {
    moving = false;
  }
}
