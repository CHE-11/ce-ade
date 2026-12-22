import { confirm } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import { chatModeRequest } from "@/lib/git-client";
import { fileName, projectKey } from "@/lib/paths";
import { acquireProjectWatch } from "@/lib/project-watch";
import { indexProject, renameProjectPath } from "@/lib/workbench-client";
import { UNFILED } from "@/lib/stores/chat-mode";
import type { Workspace } from "@/lib/use-git-ui";
import { ExplorerPanel } from "../Panels/ExplorerPanel/ExplorerPanel";
import type { ChatDocument } from "./ChatModeEditor";
import type { useChatToolTabs } from "./ChatModeToolTabs";

type Tools = ReturnType<typeof useChatToolTabs>;
const fileId = (name: string) => "file-" + encodeURIComponent(name);

export function useChatFiles(folder: string, visible: boolean, tools: Tools, error: (message: string) => void) {
  const [root, setRoot] = useState<string>();
  const [docs, setDocs] = useState<ChatDocument[]>([]);
  const openDocs = useRef(docs);
  openDocs.current = docs;
  useEffect(() => () => {
    for (const doc of openDocs.current) {
      doc.cancelAutoSave?.();
      doc.queuedSave = undefined;
    }
  }, []);
  const active = docs.find(doc => fileId(doc.name) === tools.active);
  const request = useRef(0);
  const moving = useRef(false);
  const changed = () => setDocs(current => [...current]);

  useEffect(() => {
    if (!visible || root) return;
    let stale = false;
    void chatModeRequest(folder, { kind: "sharedDirectory" }).then(
      path => { if (!stale) setRoot(path); },
      reason => { if (!stale) error(String(reason)); },
    );
    return () => { stale = true; };
  }, [folder, visible, root, error]);

  useEffect(() => {
    return () => { request.current++; };
  }, [visible, tools.active]);

  useEffect(() => {
    const check = (event: Event) => {
      if (docs.some(doc => doc.saving)) event.preventDefault();
      if (docs.some(doc => doc.text !== doc.original)) {
        (event as CustomEvent<{ dirty: boolean }>).detail.dirty = true;
      }
    };
    window.addEventListener("check-window-close", check);
    return () => window.removeEventListener("check-window-close", check);
  }, [docs]);

  async function open(name: string) {
    if (!root) return;
    if (moving.current) return error("Wait for the file move to finish.");
    const ticket = ++request.current;
    const existing = docs.find(doc => projectKey(doc.name) === projectKey(name));
    if (existing) return tools.select(fileId(existing.name));
    try {
      const image = /\.(png|jpe?g|gif|webp|bmp|avif|ico|heic|heif)$/i.test(name);
      const content = await chatModeRequest(folder, {
        kind: image ? "previewImage" : "readFile", name: "files/" + name, project: UNFILED,
      });
      if (ticket !== request.current) return;
      const text = image ? "" : content;
      const doc = { directory: root, name, project: UNFILED, text, original: text, image: image ? content : undefined };
      setDocs(current => [...current, doc]);
      tools.select(fileId(name));
    } catch (caught) {
      if (ticket === request.current) error(String(caught));
    }
  }

  async function close(id: string) {
    const doc = docs.find(item => fileId(item.name) === id);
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
    const open = openDocs.current.find(doc => projectKey(doc.name) === key || projectKey(doc.name).startsWith(key + "/"));
    if (open) throw new Error(`Close ${open.name} before changing this path.`);
  }

  async function move(from: string, to: string, replace: boolean) {
    if (!root || moving.current) throw new Error("Wait for the current move to finish.");
    checkClosed(to);
    const key = projectKey(from);
    const affected = openDocs.current.filter(doc => {
      const path = projectKey(doc.name);
      return path === key || path.startsWith(key + "/");
    });
    if (affected.some(doc => doc.saving || doc.confirmingClose)) {
      throw new Error("Finish saving or closing the selected files before moving them.");
    }
    moving.current = true;
    request.current++;
    // Keep the document objects alive for pending autosaves and unsaved text.
    for (const doc of affected) doc.saving = true;
    try {
      await renameProjectPath(root, from, to, [], replace);
      const ids = new Map<string, string>();
      for (const doc of affected) {
        const previous = fileId(doc.name);
        doc.name = to + doc.name.slice(from.length);
        ids.set(previous, fileId(doc.name));
      }
      if (ids.size) tools.moveFileTabs(ids);
    } finally {
      moving.current = false;
      for (const doc of affected) {
        doc.saving = false;
        const queued = doc.queuedSave;
        doc.queuedSave = undefined;
        queued?.();
      }
      if (affected.length) changed();
    }
  }

  // Sessions outlive the render in which a file was opened.
  function openDraft(name: string) {
    const doc = openDocs.current.find(item => item.name === name);
    return doc && doc.text !== doc.original ? doc.text : undefined;
  }

  const tabs = docs.map(doc => ({
    id: fileId(doc.name), kind: "file" as const, title: fileName(doc.name), dirty: doc.original !== doc.text,
  }));
  return { root, active, docs, open, close, changed, tabs, checkClosed, move, openDraft };
}

export function ChatModeFiles({ files, workspace, visible, width, attach, terminal, error }: {
  files: ReturnType<typeof useChatFiles>;
  workspace: Workspace;
  visible: boolean;
  width: number;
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

  return <aside id="chat-mode-files" aria-label="Files" style={{ width }} className="flex min-w-0 shrink-0 flex-col overflow-hidden bg-chrome">
    {files.root && <ExplorerPanel instance="chat-files" project={files.root} projectName="Files"
      workspace={{ ...workspace, diff: null, reportError: error }} visible={visible} reveal={null}
      chatFiles={{ active: files.active?.name, attach, checkClosed: files.checkClosed, move: files.move }}
      onOpenFile={name => void files.open(name)} onOpenTerminal={terminal} />}
  </aside>;
}
