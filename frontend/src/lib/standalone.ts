import { create } from "zustand";
import { open, confirm, message } from "@tauri-apps/plugin-dialog";
import type { StandaloneDocument } from "../../../types/git";
import { standaloneDocument } from "./git-client";
import { type PathMove, movedPaths, removedPaths, projectKey, joinPath, sameProject, fileName, isPdfPath, isImagePath } from "./paths";
import { readState, writeState } from "./workspace-state";
import { fileHistory, fileAttachment } from "./standalone-context";

type Session = StandaloneDocument & {
  draft: string;
  error?: string;
  saving?: boolean;
  proposal?: { text: string; snapshot: string; conversation: string };
};
type Files = { agentPath: string; active: string; recent: string[]; docs: Map<string, Session>; openNonce: number };
const key = "standalone-files";
export function dirtyFile(doc: Session) {
  return doc.draft !== doc.file.text;
}

// Temporary files have their own selection, pending reads and drafts, even for a path also open in Chat.
function createFileSession(persist: boolean) {
  const useFiles = create<Files>(() => ({ agentPath: "", active: "", recent: [], docs: new Map(), openNonce: 0 }));
  let sequence = 0;

  function select(active: string, recent = useFiles.getState().recent, agentPath = "") {
    if (persist) writeState(key, { active, recent });
    useFiles.setState(state => ({ active, recent, agentPath, openNonce: active ? state.openNonce + 1 : state.openNonce }));
  }
  function leaveFile() {
    sequence++;
    select("");
  }
  function updateFile(path: string, change: Partial<Session>) {
    const docs = new Map(useFiles.getState().docs);
    const doc = docs.get(path);
    if (!doc) return;
    docs.set(path, { ...doc, ...change });
    useFiles.setState({ docs });
  }
  function checkClosed(root: string, relative: string) {
    const target = projectKey(joinPath(root, relative));
    for (const path of useFiles.getState().docs.keys()) {
      const key = projectKey(path);
      if (key === target || key.startsWith(target + "/")) throw new Error("Close " + fileName(path) + " first.");
    }
  }

  function moveFiles(root: string, moves: PathMove[], apply: () => Promise<unknown>) {
    return changeFiles(movedPaths(moves, path => checkClosed(root, path), root), apply);
  }

  function removeFiles(root: string, relative: string, apply: () => Promise<void>) {
    return changeFiles(removedPaths(joinPath(root, relative)), apply);
  }

  async function changeFiles(nextPath: (path: string) => string | null, apply: () => Promise<unknown>) {
    const affected = [...useFiles.getState().docs.values()].filter(doc => nextPath(doc.path) !== doc.path);
    if (affected.some(doc => doc.saving)) throw new Error("Wait for the selected files to finish saving.");
    sequence++;
    for (const doc of affected) updateFile(doc.path, { saving: true });
    try {
      await apply();
    } catch (error) {
      for (const doc of affected) updateFile(doc.path, { saving: false });
      throw error;
    }
    const state = useFiles.getState();
    const docs = new Map<string, Session>();
    for (const [previous, doc] of state.docs) {
      const path = nextPath(previous);
      if (path === null) continue;
      docs.set(path, path === previous ? doc : { ...doc, path, file: { ...doc.file, path }, saving: false });
    }
    const recent = [...new Set(state.recent.map(nextPath).filter(path => path !== null))];
    const active = nextPath(state.active) ?? recent.find(path => docs.has(path)) ?? "";
    if (persist) writeState(key, { active, recent });
    useFiles.setState({ docs, active, recent, agentPath: nextPath(state.agentPath) ?? "" });
  }

  async function saveFile(path: string) {
    const doc = useFiles.getState().docs.get(path);
    if (!doc || doc.saving || !dirtyFile(doc)) return;
    updateFile(path, { saving: true });
    try {
      const saved = await standaloneDocument(path, { previous: doc.file.text, mtimeMs: doc.file.mtimeMs, text: doc.draft });
      const current = useFiles.getState().docs.get(path);
      updateFile(path, { ...saved, draft: current?.draft === doc.draft ? saved.file.text : current?.draft ?? saved.file.text, error: undefined });
    } catch (e) {
      updateFile(path, { error: String(e) });
    } finally {
      updateFile(path, { saving: false });
    }
  }
  async function refreshFile(path: string, discard = false) {
    const doc = useFiles.getState().docs.get(path);
    if (!doc || doc.saving) return;
    if (discard && dirtyFile(doc) && !await confirm("Discard edits and reload from disk?")) return;
    try {
      const next = await standaloneDocument(path);
      if (useFiles.getState().docs.get(path) !== doc) return;
      if (path !== next.path) throw Error("The file target changed. Reopen the file.");
      if (!discard && dirtyFile(doc)) {
        if (doc.file.mtimeMs !== next.file.mtimeMs || doc.file.text !== next.file.text) throw Error("File changed on disk. Copy your edits before reloading.");
        return;
      }
      updateFile(path, { ...next, draft: next.file.text, error: undefined });
    } catch (e) {
      if (useFiles.getState().docs.get(path) === doc) updateFile(path, { error: String(e) });
    }
  }
  function closeAgentFile() {
    useFiles.setState({ agentPath: "" });
  }

  async function openFiles(paths: string[], mode: "agent" | "chat" = "chat", onOpened?: () => void) {
    const ticket = ++sequence;
    for (const input of paths) {
      try {
        const result = await standaloneDocument(input);
        if (ticket !== sequence) return;
        const { recent, docs } = useFiles.getState();
        const path = result.path;
        if (!docs.has(path)) {
          useFiles.setState({ docs: new Map(docs).set(path, { ...result, draft: result.file.text }) });
        } else void refreshFile(path);
        const next = [path, ...recent.filter(p => !sameProject(p, path))];
        if (mode === "agent") select("", next, path);
        else select(path, next);
        onOpened?.();
      } catch (e) {
        if (ticket === sequence) await message(String(e), { kind: "error", title: "Open File" });
      }
    }
  }
  async function closeLocalFile(path: string, forget = false) {
    const doc = useFiles.getState().docs.get(path);
    if (doc?.saving || (doc && dirtyFile(doc) && !await confirm("Discard edits to " + fileName(path) + "?"))) return false;
    const { docs, active, recent, agentPath } = useFiles.getState();
    if (doc !== docs.get(path)) return false;
    const next = new Map(docs);
    next.delete(path);
    if (forget || active === path || agentPath === path) select(active === path ? "" : active, forget ? recent.filter(p => p !== path) : recent, agentPath === path ? "" : agentPath);
    useFiles.setState({ docs: next });
    return true;
  }
  return { useFiles, checkClosed, moveFiles, removeFiles, leaveFile, updateFile, saveFile, refreshFile, closeAgentFile, openFiles, closeLocalFile };
}

export const workspaceFiles = createFileSession(true);
export const temporaryFiles = createFileSession(false);
export const { useFiles, leaveFile, updateFile, saveFile, refreshFile, closeAgentFile, openFiles, closeLocalFile } = workspaceFiles;

export async function confirmFileExit() {
  const docs = [...useFiles.getState().docs.values(), ...temporaryFiles.useFiles.getState().docs.values()];
  if (docs.some(doc => doc.saving)) return false;
  return !docs.some(dirtyFile) || confirm("Discard unsaved standalone file changes and quit?", { kind: "warning" });
}

export async function chooseFile() {
  try {
    const picked = await open({ directory: false, multiple: false, title: "Open File" });
    if (picked) await openFiles([picked]);
  } catch (e) {
    await message(String(e), { kind: "error" });
  }
}
export function restoreFiles() {
  const saved = fileHistory(readState(key, null));
  useFiles.setState({ recent: saved.recent });
  return saved.active;
}
export async function forgetFile(path: string) {
  await closeLocalFile(path, true);
}
export async function standaloneAttachments(project: string, extras: {path: string; folder: boolean}[]) {
  const path = project.slice("standalone:".length);
  await refreshFile(path);
  const doc = useFiles.getState().docs.get(path);
  if (!doc || doc.error || doc.saving) throw Error(doc?.error ?? "Reopen the file or wait for saving to finish.");
  const media = isPdfPath(path) || isImagePath(path);
  if (!media && (doc.file.binary || doc.file.tooLarge)) throw Error("Unsupported binary or oversized text file.");
  return fileAttachment(path, media ? null : doc.draft, extras);
}
