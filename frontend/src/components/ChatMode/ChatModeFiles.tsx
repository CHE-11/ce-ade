import { confirm } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import { chatModeRequest } from "@/lib/git-client";
import { type MoveOpenFiles, fileName, movedPaths, projectKey, removedPaths } from "@/lib/paths";
import { acquireProjectWatch } from "@/lib/project-watch";
import { indexProject } from "@/lib/workbench-client";
import { UNFILED } from "@/lib/stores/chat-mode";
import type { Workspace } from "@/lib/use-git-ui";
import { ExplorerPanel } from "../Panels/ExplorerPanel/ExplorerPanel";
import type { ChatDocument } from "./ChatModeEditor";

type Tools = { active: string | null; select: (key: string) => void; close: (key: string) => void };

export function useChatFiles(folder: string, visible: boolean, tools: Tools, error: (message: string) => void) {
  const [directory, setDirectory] = useState<{ folder: string; path: string }>();
  const root = directory?.folder === folder ? directory.path : undefined;
  // Keep unsaved buffers if App Config changes, but never attach them to a different chat folder.
  const [buffers, setDocs] = useState<(ChatDocument & { folder: string })[]>([]);
  const docs = buffers.filter(doc => doc.folder === folder);
  const openDocs = useRef(buffers);
  openDocs.current = buffers;
  useEffect(() => () => {
    for (const doc of openDocs.current) {
      doc.cancelAutoSave?.();
      doc.queuedSave = undefined;
    }
  }, []);
  const active = docs.find(doc => doc.id === tools.active);
  const request = useRef(0);
  const moving = useRef(false);
  const changed = () => setDocs(current => [...current]);

  useEffect(() => {
    if (!visible || root) return;
    let stale = false;
    void chatModeRequest(folder, { kind: "sharedDirectory" }).then(
      path => { if (!stale) setDirectory({ folder, path }); },
      reason => { if (!stale) error(String(reason)); },
    );
    return () => { stale = true; };
  }, [folder, visible, root, error]);

  useEffect(() => {
    return () => { request.current++; };
  }, [folder, visible, tools.active]);

  useEffect(() => {
    const check = (event: Event) => {
      if (buffers.some(doc => doc.saving)) event.preventDefault();
      if (buffers.some(doc => doc.text !== doc.original)) {
        (event as CustomEvent<{ dirty: boolean }>).detail.dirty = true;
      }
    };
    window.addEventListener("check-window-close", check);
    return () => window.removeEventListener("check-window-close", check);
  }, [buffers]);

  async function open(name: string) {
    if (!root) return;
    if (moving.current) return error("Wait for the file move to finish.");
    const ticket = ++request.current;
    const existing = docs.find(doc => projectKey(doc.name) === projectKey(name));
    if (existing) return tools.select(existing.id);
    try {
      const image = /\.(png|jpe?g|gif|webp|bmp|avif|ico|heic|heif)$/i.test(name);
      const content = await chatModeRequest(folder, {
        kind: image ? "previewImage" : "readFile", name: "files/" + name, project: UNFILED,
      });
      if (ticket !== request.current) return;
      const text = image ? "" : content;
      // A tab stays in its pane through a rename, even if its old name is opened again.
      const key = "file-" + encodeURIComponent(name);
      const id = openDocs.current.some(doc => doc.id === key) ? key + ":" + ticket : key;
      const doc = { id, folder, directory: root, name, project: UNFILED, text, original: text, image: image ? content : undefined };
      setDocs(current => [...current, doc]);
      tools.select(id);
    } catch (caught) {
      if (ticket === request.current) error(String(caught));
    }
  }

  async function close(id: string) {
    const doc = docs.find(item => item.id === id);
    if (doc) {
      if (doc.saving || doc.confirmingClose) return false;
      if (doc.text !== doc.original) {
        doc.confirmingClose = true;
        const resume = doc.cancelAutoSave?.();
        let discard = false;
        try {
          discard = await confirm(`Discard unsaved changes to ${doc.name}?`);
        } finally {
          doc.confirmingClose = false;
          if (!discard) resume?.();
        }
        if (!discard || doc.saving) return false;
      }
      doc.cancelAutoSave?.();
      setDocs(current => current.filter(item => item !== doc));
    }
    tools.close(id);
  }

  function checkClosed(path: string) {
    const key = projectKey(path);
    const open = openDocs.current.find(doc => doc.folder === folder && (projectKey(doc.name) === key || projectKey(doc.name).startsWith(key + "/")));
    if (open) throw new Error(`Close ${open.name} before changing this path.`);
  }

  async function changeFiles(nextPath: (name: string) => string | null, apply: () => Promise<unknown>) {
    if (!root || moving.current) throw new Error("Wait for the current file operation to finish.");
    const affected = openDocs.current.filter(doc => nextPath(doc.name) !== doc.name);
    if (affected.some(doc => doc.saving || doc.confirmingClose)) {
      throw new Error("Finish saving or closing the selected files first.");
    }
    moving.current = true;
    request.current++;
    for (const doc of affected) doc.saving = true;
    const removed = new Set<ChatDocument>();
    try {
      await apply();
      for (const doc of affected) {
        const name = nextPath(doc.name);
        if (name !== null) doc.name = name;
        else {
          removed.add(doc);
          doc.cancelAutoSave?.();
          doc.queuedSave = undefined;
          tools.close(doc.id);
        }
      }
    } finally {
      moving.current = false;
      for (const doc of affected) {
        // Keep a deleted editor from saving on blur while it unmounts.
        if (removed.has(doc)) continue;
        doc.saving = false;
        const queued = doc.queuedSave;
        doc.queuedSave = undefined;
        queued?.();
      }
      if (affected.length) setDocs(current => current.filter(doc => !removed.has(doc)));
    }
  }

  const move: MoveOpenFiles = async (moves, apply) => changeFiles(movedPaths(moves, checkClosed), apply);
  const remove = (path: string, apply: () => Promise<void>) => changeFiles(removedPaths(path), apply);

  // Sessions outlive the render in which a file was opened.
  function openDraft(name: string) {
    const doc = openDocs.current.find(item => item.folder === folder && item.name === name);
    return doc && doc.text !== doc.original ? doc.text : undefined;
  }

  const tabs = docs.map(doc => ({
    id: doc.id, kind: "file" as const, title: fileName(doc.name), dirty: doc.original !== doc.text,
  }));
  return { root, active, docs, open, close, changed, tabs, checkClosed, move, remove, openDraft };
}

export function ChatModeFiles({ files, workspace, visible, attach, terminal, error }: {
  files: ReturnType<typeof useChatFiles>;
  workspace: Workspace;
  visible: boolean;
  attach: (path: string, folder: boolean) => void;
  terminal: (cwd: string) => void;
  error: (message: string) => void;
}) {
  const root = files.root;
  useEffect(() => {
    if (!visible || !root) return;
    const watch = acquireProjectWatch(root);
    let current = true;
    void watch.ready.then(async () => {
      if (current) await indexProject(root);
    }).catch(reason => { if (current) error(String(reason)); });
    return () => { current = false; watch.release(); };
  }, [root, visible, error]);

  return <aside id="chat-mode-files" aria-label="Files" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-chrome">
    {files.root && <ExplorerPanel instance="chat-files" project={files.root} projectName="Files"
      workspace={{ ...workspace, diff: null, reportError: error }} visible={visible} reveal={null}
      chatFiles={{ active: files.active?.name, attach, checkClosed: files.checkClosed, move: files.move, remove: files.remove }}
      onOpenFile={name => void files.open(name)} onOpenTerminal={terminal} />}
  </aside>;
}
