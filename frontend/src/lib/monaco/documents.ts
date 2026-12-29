import type { editor as MonacoEditor } from "monaco-editor";
import { isExternalFile, useEditor, type DocState } from "../stores/editor";
import { useSettings } from "../stores/settings";
import { filePath, isImagePath, isPdfPath } from "../paths";
import { messageOf } from "../tree";
import { readTextFile, statPath, writeTextFile } from "../workbench-client";
import { attachModel, filesChanged, modelSaved, switchProject } from "../lsp/manager";
import { monaco, setupMonaco } from "./setup";
import { trackErrors } from "./errors";
import { refreshMissingImports } from "./missing-imports";

type Entry = {
  model: MonacoEditor.ITextModel;
  savedVersion: number;
  lastUsed: number;
  listener: { dispose(): void };
  doc?: DocState;
};

const entries = new Map<string, Entry>();
const loading = new Map<string, Promise<MonacoEditor.ITextModel | null>>();
let currentProject: string | null = null;
let projectGeneration = 0;
let access = 0;
// Limit only clean models from the last project. Active files and their
// undo stacks remain owned by the editor until the user closes them.
const CACHE_MODELS = 32;
const CACHE_TEXT_BYTES = 8_000_000;

export type SaveOutcome = "saved" | "conflict" | "failed" | "skipped";

function key(project: string, path: string) {
  return `${project}\u0000${path}`;
}

export function modelUri(project: string, path: string) {
  const uri = monaco.Uri.file(filePath(project, path));
  // A clean model can still be cached under the file's home project.
  return isExternalFile(project, path) ? uri.with({ query: "temporary" }) : uri;
}

export function cachedDocsForProject(project: string | null): Record<string, DocState> {
  if (!project) return {};
  const docs: Record<string, DocState> = {};
  const prefix = `${project}\u0000`;
  for (const [id, entry] of entries) {
    if (!id.startsWith(prefix)) continue;
    if (entry.model.isDisposed() || entry.doc?.status !== "ready" || entry.doc.dirty) continue;
    docs[id.slice(prefix.length)] = entry.doc;
  }
  return docs;
}

export function documentModel(project: string, path: string) {
  const entry = entries.get(key(project, path));
  if (entry) entry.lastUsed = ++access;
  return entry?.model ?? null;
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

function trackModel(project: string, path: string, model: MonacoEditor.ITextModel, dirty = false) {
  const entry: Entry = {
    model,
    savedVersion: dirty ? -1 : model.getAlternativeVersionId(),
    lastUsed: ++access,
    listener: model.onDidChangeContent(() => {
      if (currentProject !== project) return;
      const changed = model.getAlternativeVersionId() !== entry.savedVersion;
      const doc = useEditor.getState().docs[path];
      if (doc && doc.dirty !== changed) useEditor.getState().setDoc(path, { dirty: changed });
      scheduleAutoSave(project, path);
    }),
  };
  entries.set(key(project, path), entry);
  trackErrors(project, path, model);
  if (!isExternalFile(project, path)) attachModel(project, model);
}

/** Loads a file into a Monaco model, once. Binary, oversized, image, and PDF files only get document state. */
export function loadDocument(project: string, path: string): Promise<MonacoEditor.ITextModel | null> {
  setupMonaco();
  const id = key(project, path);
  const existing = entries.get(id);
  if (existing) {
    existing.lastUsed = ++access;
    if (!isExternalFile(project, path)) attachModel(project, existing.model);
    if (currentProject === project && existing.doc && !useEditor.getState().docs[path]) {
      useEditor.getState().setDoc(path, existing.doc);
      void documentsChangedOnDisk(project, [path]);
    }
    return Promise.resolve(existing.model);
  }
  const pending = loading.get(id);
  if (pending) return pending;
  const store = useEditor.getState();
  if (isPdfPath(path)) {
    store.setDoc(path, { status: "pdf", language: "pdf", error: null });
    void statPath(project, path)
      .then((stat) => {
        if (currentProject !== project) return;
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
  const generation = projectGeneration;
  const task: Promise<MonacoEditor.ITextModel | null> = readTextFile(project, path)
    .then((file) => {
      if (currentProject !== project || generation !== projectGeneration || loading.get(id) !== task) return null;
      if (file.binary || file.tooLarge) {
        useEditor.getState().setDoc(path, { status: file.binary ? "binary" : "tooLarge", mtimeMs: file.mtimeMs, error: null });
        return null;
      }
      const uri = modelUri(project, path);
      const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(file.text, undefined, uri);
      if (model.getValue() !== file.text) model.setValue(file.text);
      model.setEOL(eolOf(file.eol));
      trackModel(project, path, model);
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
      return model;
    })
    .catch((caught) => {
      if (currentProject !== project || generation !== projectGeneration || loading.get(id) !== task) return null;
      useEditor.getState().setDoc(path, { status: "error", error: messageOf(caught) });
      return null;
    })
    .finally(() => { if (loading.get(id) === task) loading.delete(id); });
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
    if (entries.get(key(project, path)) !== entry) return "skipped";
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
    if (entries.get(key(project, path)) !== entry) return "skipped";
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
    if (entries.get(key(project, path)) !== entry) return "skipped";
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
  const version = entry.model.getAlternativeVersionId();
  const file = await readTextFile(project, path);
  if (currentProject !== project || entries.get(key(project, path)) !== entry || entry.model.isDisposed()) return;
  if (entry.model.getAlternativeVersionId() !== version) {
    useEditor.getState().setDoc(path, { diskChanged: true });
    return;
  }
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
  loading.delete(id);
  window.clearTimeout(autoSaveTimers.get(id));
  autoSaveTimers.delete(id);
  const entry = entries.get(id);
  if (entry) {
    entry.listener.dispose();
    entry.model.dispose();
    entries.delete(id);
  }
  useEditor.getState().dropDoc(path);
}

/** Keep the most recently used clean models from the project being left. */
export function switchDocumentsProject(project: string | null) {
  if (currentProject === project) return;
  const previous = currentProject;
  for (const [id, entry] of entries) {
    if (previous && id.startsWith(`${previous}\u0000`)) {
      const liveDoc = useEditor.getState().docs[id.slice(previous.length + 1)];
      if (liveDoc) entry.doc = liveDoc;
    }
  }
  currentProject = project;
  projectGeneration += 1;
  loading.clear();
  for (const timer of autoSaveTimers.values()) window.clearTimeout(timer);
  autoSaveTimers.clear();
  switchProject(project);
  let remaining = CACHE_TEXT_BYTES;
  let slots = CACHE_MODELS;
  const byRecency = [...entries].sort((a, b) => b[1].lastUsed - a[1].lastUsed);
  for (const [id, entry] of byRecency) {
    if (project && id.startsWith(project + "\0")) continue;
    const eligible = project && previous && id.startsWith(previous + "\0") &&
      entry.doc?.status === "ready" && !entry.doc.dirty && !entry.model.isDisposed() && !isExternalFile(previous, entry.doc.path);
    const bytes = eligible ? entry.model.getValueLength() * 2 : Infinity;
    if (slots > 0 && bytes <= remaining) {
      remaining -= bytes;
      slots--;
    } else {
      entry.listener.dispose();
      entry.model.dispose();
      entries.delete(id);
    }
  }
}

export async function renameDocument(project: string, from: string, to: string) {
  const pending = [];
  for (const [id, entry] of [...entries]) {
    const path = id.slice(project.length + 1);
    if (!id.startsWith(`${project}\u0000`)) continue;
    if (path !== from && !path.startsWith(`${from}/`) && !path.startsWith(`${from}\\`)) continue;
    const next = path === from ? to : `${to}${path.slice(from.length)}`;
    const dirty = entry.model.getAlternativeVersionId() !== entry.savedVersion;
    const text = dirty ? entry.model.getValue() : null;
    window.clearTimeout(autoSaveTimers.get(id));
    autoSaveTimers.delete(id);
    entry.listener.dispose();
    entry.model.dispose();
    entries.delete(id);
    if (text === null) {
      pending.push(loadDocument(project, next));
      continue;
    }
    // Transfer unsaved text immediately, even if the project changes before disk reads finish.
    const model = monaco.editor.createModel(text, undefined, modelUri(project, next));
    const doc = useEditor.getState().docs[next];
    if (doc) model.setEOL(eolOf(doc.eol));
    trackModel(project, next, model, true);
    useEditor.getState().setDoc(next, { dirty: true, language: model.getLanguageId() });
    scheduleAutoSave(project, next);
  }
  await Promise.all(pending);
}

/** Handles watcher paths: clean models reload, edited ones get a "changed on disk" notice. */
export async function documentsChangedOnDisk(project: string, paths: string[] | null) {
  const affected = paths && new Set(paths);
  const targets = [...entries.keys()]
    .filter((id) => id.startsWith(`${project}\u0000`))
    .map((id) => id.slice(project.length + 1))
    .filter((path) => !affected || affected.has(path));
  if (paths) filesChanged(project, paths);
  refreshMissingImports(project);
  for (const path of targets) {
    if (currentProject !== project) return;
    const doc = useEditor.getState().docs[path];
    if (!doc) continue;
    try {
      const stat = await statPath(project, path);
      if (currentProject !== project || useEditor.getState().docs[path] !== doc) continue;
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
      if (currentProject !== project) return;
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
      if (currentProject === project && useEditor.getState().docs[path]?.dirty) {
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
