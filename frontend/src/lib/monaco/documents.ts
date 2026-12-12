import type { editor as MonacoEditor } from "monaco-editor";
import { useEditor } from "../stores/editor";
import { useSettings } from "../stores/settings";
import { filePath, isImagePath, isPdfPath } from "../paths";
import { messageOf } from "../tree";
import { readTextFile, statPath, writeTextFile } from "../workbench-client";
import { attachModel, filesChanged, modelSaved, switchProject } from "../lsp/manager";
import { monaco, setupMonaco } from "./setup";

type Entry = {
  model: MonacoEditor.ITextModel;
  savedVersion: number;
  listener: { dispose(): void };
};

const entries = new Map<string, Entry>();
const loading = new Map<string, Promise<MonacoEditor.ITextModel | null>>();
let currentProject: string | null = null;

export type SaveOutcome = "saved" | "conflict" | "failed" | "skipped";

function key(project: string, path: string) {
  return `${project}\u0000${path}`;
}

export function modelUri(project: string, path: string) {
  return monaco.Uri.file(filePath(project, path));
}

export function documentModel(project: string, path: string) {
  return entries.get(key(project, path))?.model ?? null;
}

function markSaved(project: string, path: string) {
  const entry = entries.get(key(project, path));
  if (!entry) return;
  entry.savedVersion = entry.model.getAlternativeVersionId();
  useEditor.getState().setDoc(path, { dirty: false, conflict: false, diskChanged: false });
}

function eolOf(value: "lf" | "crlf") {
  return value === "crlf" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF;
}

/** Loads a file into a Monaco model, once. Binary, oversized, image, and PDF files only get document state. */
export function loadDocument(project: string, path: string): Promise<MonacoEditor.ITextModel | null> {
  setupMonaco();
  const id = key(project, path);
  const existing = entries.get(id);
  if (existing) return Promise.resolve(existing.model);
  const pending = loading.get(id);
  if (pending) return pending;
  const store = useEditor.getState();
  if (isPdfPath(path)) {
    store.setDoc(path, { status: "pdf", language: "pdf", error: null });
    void statPath(project, path)
      .then((stat) => {
        const current = useEditor.getState().docs[path];
        if (!current || current.status !== "pdf" || !stat.exists || current.mtimeMs === stat.mtimeMs) return;
        useEditor.getState().setDoc(path, { mtimeMs: stat.mtimeMs });
      })
      .catch(() => undefined);
    return Promise.resolve(null);
  }
  if (isImagePath(path) && !path.toLowerCase().endsWith(".svg")) {
    store.setDoc(path, { status: "image", error: null });
    return Promise.resolve(null);
  }
  if (!store.docs[path]) {
    store.setDoc(path, { status: "loading" });
  }
  const task = readTextFile(project, path)
    .then((file) => {
      if (currentProject !== project) return null;
      if (file.binary || file.tooLarge) {
        useEditor.getState().setDoc(path, { status: file.binary ? "binary" : "tooLarge", mtimeMs: file.mtimeMs, error: null });
        return null;
      }
      const uri = modelUri(project, path);
      const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(file.text, undefined, uri);
      if (model.getValue() !== file.text) model.setValue(file.text);
      model.setEOL(eolOf(file.eol));
      const entry: Entry = {
        model,
        savedVersion: model.getAlternativeVersionId(),
        listener: model.onDidChangeContent(() => {
          const dirty = model.getAlternativeVersionId() !== entry.savedVersion;
          const doc = useEditor.getState().docs[path];
          if (doc && doc.dirty !== dirty) {
            useEditor.getState().setDoc(path, { dirty });
          }
          scheduleAutoSave(project, path);
        }),
      };
      entries.set(id, entry);
      useEditor.getState().setDoc(path, {
        status: "ready",
        error: null,
        encoding: file.encoding,
        eol: file.eol,
        mtimeMs: file.mtimeMs,
        dirty: false,
        deleted: false,
        diskChanged: false,
        conflict: false,
        language: model.getLanguageId(),
      });
      attachModel(project, model);
      return model;
    })
    .catch((caught) => {
      useEditor.getState().setDoc(path, { status: "error", error: messageOf(caught) });
      return null;
    })
    .finally(() => loading.delete(id));
  loading.set(id, task);
  return task;
}

async function formatModel(model: MonacoEditor.ITextModel) {
  const editor = monaco.editor.getEditors().find((item) => item.getModel() === model);
  const action = editor?.getAction("editor.action.formatDocument");
  if (!action || !action.isSupported()) return;
  try {
    await action.run();
  } catch {
    // A formatter that fails leaves the text as typed.
  }
}

/** Saves one document. Without `force`, a file that changed on disk since it was read is not overwritten. */
export async function saveDocument(project: string, path: string, force = false): Promise<SaveOutcome> {
  const entry = entries.get(key(project, path));
  const doc = useEditor.getState().docs[path];
  if (!entry || !doc || doc.status !== "ready") return "skipped";
  if (useSettings.getState().editor.formatOnSave) {
    await formatModel(entry.model);
  }
  const version = entry.model.getAlternativeVersionId();
  try {
    const result = await writeTextFile({
      project,
      path,
      text: entry.model.getValue(monaco.editor.EndOfLinePreference.LF),
      encoding: doc.encoding,
      eol: doc.eol,
      expectedMtimeMs: force || doc.deleted ? null : doc.mtimeMs,
    });
    if (result.conflict) {
      useEditor.getState().setDoc(path, { conflict: true, diskChanged: true });
      return "conflict";
    }
    entry.savedVersion = version;
    useEditor.getState().setDoc(path, {
      mtimeMs: result.mtimeMs,
      dirty: entry.model.getAlternativeVersionId() !== version,
      conflict: false,
      diskChanged: false,
      deleted: false,
    });
    modelSaved(entry.model);
    return "saved";
  } catch (caught) {
    useEditor.getState().setDoc(path, { error: messageOf(caught) });
    return "failed";
  }
}

/** Replaces the model text with the file on disk. The replacement can be undone. */
export async function reloadDocument(project: string, path: string) {
  const entry = entries.get(key(project, path));
  if (!entry) {
    useEditor.getState().dropDoc(path);
    await loadDocument(project, path);
    return;
  }
  const file = await readTextFile(project, path);
  if (file.binary || file.tooLarge) {
    disposeDocument(project, path);
    useEditor.getState().setDoc(path, { status: file.binary ? "binary" : "tooLarge" });
    return;
  }
  const model = entry.model;
  if (model.getValue(monaco.editor.EndOfLinePreference.LF) !== file.text.replace(/\r\n/g, "\n")) {
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: file.text }], () => null);
  }
  model.setEOL(eolOf(file.eol));
  useEditor.getState().setDoc(path, { encoding: file.encoding, eol: file.eol, mtimeMs: file.mtimeMs, deleted: false });
  markSaved(project, path);
}

export function revertDocument(project: string, path: string) {
  return reloadDocument(project, path);
}

export function disposeDocument(project: string, path: string) {
  const id = key(project, path);
  const entry = entries.get(id);
  if (entry) {
    entry.listener.dispose();
    entry.model.dispose();
    entries.delete(id);
  }
  useEditor.getState().dropDoc(path);
}

/** Drops every model that belongs to another project. */
export function switchDocumentsProject(project: string | null) {
  currentProject = project;
  switchProject(project);
  for (const [id, entry] of entries) {
    if (!project || !id.startsWith(`${project}\u0000`)) {
      entry.listener.dispose();
      entry.model.dispose();
      entries.delete(id);
    }
  }
}

export function renameDocument(project: string, from: string, to: string) {
  for (const [id, entry] of [...entries]) {
    const path = id.slice(project.length + 1);
    if (!id.startsWith(`${project}\u0000`)) continue;
    if (path !== from && !path.startsWith(`${from}/`)) continue;
    const next = path === from ? to : `${to}${path.slice(from.length)}`;
    const text = entry.model.getValue();
    const dirty = entry.model.getAlternativeVersionId() !== entry.savedVersion;
    entry.listener.dispose();
    entry.model.dispose();
    entries.delete(id);
    void loadDocument(project, next).then((model) => {
      if (model && dirty) {
        model.setValue(text);
      }
    });
  }
}

/** Handles watcher paths: clean models reload, edited ones get a "changed on disk" notice. */
export async function documentsChangedOnDisk(project: string, paths: string[] | null) {
  const targets = [...entries.keys()]
    .filter((id) => id.startsWith(`${project}\u0000`))
    .map((id) => id.slice(project.length + 1))
    .filter((path) => paths === null || paths.includes(path));
  if (paths) filesChanged(project, paths);
  for (const path of targets) {
    const doc = useEditor.getState().docs[path];
    if (!doc) continue;
    try {
      const stat = await statPath(project, path);
      if (!stat.exists) {
        useEditor.getState().setDoc(path, { deleted: true });
        continue;
      }
      if (stat.mtimeMs === doc.mtimeMs) {
        if (doc.deleted) useEditor.getState().setDoc(path, { deleted: false });
        continue;
      }
      if (doc.dirty) {
        useEditor.getState().setDoc(path, { diskChanged: true, deleted: false });
      } else {
        await reloadDocument(project, path);
      }
    } catch {
      // A file that cannot be read right now is checked again on the next change.
    }
  }
  await refreshOpenPdfs(project, paths);
}

/** Open PDF previews keep their own viewer. A newer mtime reads the file again. */
async function refreshOpenPdfs(project: string, paths: string[] | null) {
  const open = Object.values(useEditor.getState().docs).filter((doc) => doc.status === "pdf" && (paths === null || paths.includes(doc.path)));
  for (const doc of open) {
    try {
      const stat = await statPath(project, doc.path);
      const current = useEditor.getState().docs[doc.path];
      if (!current || current.status !== "pdf" || !stat.exists || stat.mtimeMs === current.mtimeMs) continue;
      useEditor.getState().setDoc(doc.path, { mtimeMs: stat.mtimeMs });
    } catch {
      // The next change checks again.
    }
  }
}

export function documentText(project: string, path: string) {
  return documentModel(project, path)?.getValue() ?? null;
}

const autoSaveTimers = new Map<string, number>();

function scheduleAutoSave(project: string, path: string) {
  const { autoSave, autoSaveDelay } = useSettings.getState().editor;
  if (autoSave !== "afterDelay") return;
  const id = key(project, path);
  const existing = autoSaveTimers.get(id);
  if (existing) window.clearTimeout(existing);
  autoSaveTimers.set(
    id,
    window.setTimeout(() => {
      autoSaveTimers.delete(id);
      if (useEditor.getState().docs[path]?.dirty) {
        void saveDocument(project, path);
      }
    }, Math.max(200, autoSaveDelay)),
  );
}

/** For "onFocusChange" auto save: saves every dirty document of the project. */
export function saveAllOnBlur(project: string) {
  if (useSettings.getState().editor.autoSave !== "onFocusChange") return;
  for (const doc of Object.values(useEditor.getState().docs)) {
    if (doc.dirty && !doc.diskChanged) void saveDocument(project, doc.path);
  }
}

export function openDocumentPaths(project: string) {
  return [...entries.keys()].filter((id) => id.startsWith(`${project}\u0000`)).map((id) => id.slice(project.length + 1));
}
