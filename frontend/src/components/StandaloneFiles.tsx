import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { FilePlus2, Minus, Square, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { fileName, isPdfPath, isImagePath } from "@/lib/paths";
import { readBinaryFile } from "@/lib/workbench-client";
import { openChange } from "@/lib/git-client";
import { readState, writeState } from "@/lib/workspace-state";
import { useAiChat } from "@/lib/stores/ai-chat";
import { useSettings } from "@/lib/stores/settings";
import { chooseFile, dirtyFile, forgetFile, leaveFile, openFiles, refreshFile, saveFile, updateFile, useFiles } from "@/lib/standalone";
import { monaco, setupMonaco } from "@/lib/monaco/setup";
import { BASE_EDITOR_OPTIONS, editorOptions } from "@/lib/monaco/options";
import { MONACO_THEME } from "@/lib/monaco/theme";
import { FileIcon } from "./Editor/FileIcon";
import { PdfPreview } from "./Editor/PdfPreview";
import { AiChatPanel } from "./SidePanels/AiChat/AiChatPanel";

const action = "rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-40";
export function RecentFiles() {
  const recent = useFiles(s => s.recent);
  const active = useFiles(s => s.active);
  const docs = useFiles(s => s.docs);
  if (!recent.length) return null;
  return <div id="recent-files" className="max-h-52 shrink-0 overflow-auto border-b border-zinc-800 p-1">
    {recent.map((path, i) => {
      const doc = docs.get(path);
      return <div id={`recent-file-${i}`} key={path} className={cn("flex items-center rounded", path === active && "bg-sky-500/15")}>
        <button id={`recent-open-${i}`} className={cn(action,"flex min-w-0 flex-1 items-center gap-2")} title={path} onClick={() => void openFiles([path])}>
          <FileIcon id={`recent-icon-${i}`} path={path} />
          <span id={`recent-name-${i}`} className="truncate">{doc && dirtyFile(doc) ? "● " : ""}{fileName(path)}</span>
        </button>
        <button id={`recent-remove-${i}`} className={action} title="Remove from recent files" onClick={() => void forgetFile(path)}><X id={`recent-x-${i}`} size={12}/></button>
      </div>;
    })}
  </div>;
}

const models = new Map<string, ReturnType<typeof monaco.editor.createModel>>();
useFiles.subscribe((state, old) => {
  for (const [path, model] of models) {
    if (!state.docs.has(path)) {
      models.delete(path);
      model.dispose();
    } else if (state.docs.get(path)?.file !== old.docs.get(path)?.file) {
      const text = state.docs.get(path)!.draft;
      if (model.getValue() !== text) model.setValue(text);
    }
  }
});

function TextEditor({ path }: {path: string}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setupMonaco();
    const doc = useFiles.getState().docs.get(path)!;
    const model = models.get(path) ?? monaco.editor.createModel(doc.draft, undefined, monaco.Uri.from({ scheme: "standalone", path: "/" + path.replaceAll("\\","/") }));
    models.set(path, model);
    const editor = monaco.editor.create(host.current!, {
      ...BASE_EDITOR_OPTIONS, ...editorOptions(useSettings.getState().editor, undefined, path),
      model, theme: MONACO_THEME, automaticLayout: true,
    });
    const key = "file-view:" + path;
    const view = readState<ReturnType<typeof editor.saveViewState>>(key, null);
    if (view) editor.restoreViewState(view);
    const changed = editor.onDidChangeModelContent(() => updateFile(path, { draft: model.getValue() }));
    const remember = () => writeState(key, editor.saveViewState());
    const scroll = editor.onDidScrollChange(remember);
    const cursor = editor.onDidChangeCursorPosition(remember);
    editor.focus();
    return () => {
      changed.dispose();
      scroll.dispose();
      cursor.dispose();
      editor.dispose();
    };
  }, [path]);
  return <div id="single-text" ref={host} className="min-h-0 flex-1" />;
}

function Media({path, mtime}: {path: string; mtime: number}) {
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  const name = fileName(path);
  const parent = path.slice(0, -name.length);
  useEffect(() => {
    if (isPdfPath(path)) return;
    let current = true;
    void readBinaryFile(parent, name).then(data => {
      if (current) setSrc("data:" + data.mime + ";base64," + data.base64);
    }).catch(e => { if (current) setError(String(e)); });
    return () => { current = false; };
  }, [parent, name, path, mtime]);
  if (isPdfPath(path)) return <PdfPreview id="single-pdf" project={parent} path={name} mtimeMs={mtime} onOpenExternal={() => void openChange(parent, name, "default")} />;
  if (error || !src) return <p id="single-media-status">{error || "Loading…"}</p>;
  return <img id="single-image" src={src} alt={name} className="min-h-0 flex-1 object-contain" onError={() => setError("No preview available.")}/>;
}

function FileDiff({ before, after }: { before: string; after: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setupMonaco();
    const original = monaco.editor.createModel(before);
    const modified = monaco.editor.createModel(after);
    const diff = monaco.editor.createDiffEditor(host.current!, {
      theme: MONACO_THEME, automaticLayout: true, readOnly: true, renderSideBySide: false,
    });
    diff.setModel({ original, modified });
    return () => {
      diff.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [before, after]);
  return <div id="single-diff" className="min-h-0 flex-1" ref={host}/>;
}

export function StandaloneFiles({ path, settings }: { path: string; settings: () => void }) {
  const doc = useFiles(s => s.docs.get(path));
  const conversation = useAiChat(s => s.conversation?.id);
  const [review, setReview] = useState<string | null>(null);
  const win = getCurrentWindow();
  const media = isPdfPath(path) || isImagePath(path);
  useEffect(() => {
    const focus = () => void refreshFile(path);
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [path]);
  useEffect(() => () => {
    if (useAiChat.getState().project.startsWith("standalone:")) useAiChat.getState().setProject(null);
  }, []);
  if (!doc) return null;
  const dirty = dirtyFile(doc);
  const proposal = doc.proposal && doc.proposal.conversation === conversation && doc.proposal.snapshot === doc.draft && !doc.error ? doc.proposal : null;
  const reviewing = proposal && review === proposal.text;
  const apply = () => {
    const model = models.get(path);
    if (!proposal || !model || model.getValue() !== proposal.snapshot) return;
    model.pushStackElement();
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: proposal.text }], () => null);
    model.pushStackElement();
    updateFile(path, { draft: model.getValue(), proposal: undefined });
    setReview(null);
  };
  return <div id="standalone" className="flex h-full flex-col bg-zinc-950 text-sm text-zinc-200">
    <header id="single-bar" className="flex h-10 shrink-0 items-center gap-1 border-b border-zinc-800 px-2">
      <button id="single-back" className={action} onClick={leaveFile}>← Projects</button>
      <button id="single-open" className={cn(action,"flex items-center gap-1")} onClick={() => void chooseFile()}><FilePlus2 id="single-open-icon" size={14}/>Open File…</button>
      <div id="single-title" data-tauri-drag-region className="flex-1 truncate px-4 text-center text-xs text-zinc-400" title={path}>{path}</div>
      <button id="single-minimize" className={action} title="Minimize" onClick={() => void win.minimize()}><Minus id="single-min-icon" size={14}/></button>
      <button id="single-maximize" className={action} title="Maximize or restore" onClick={() => void win.toggleMaximize()}><Square id="single-max-icon" size={12}/></button>
      <button id="single-close" className={action} title="Close window" onClick={() => void win.close()}><X id="single-close-icon" size={15}/></button>
    </header>
    <main id="single-main" className="flex min-h-0 flex-1">
      <aside id="single-sidebar" className="w-44 shrink-0 border-r border-zinc-800 max-lg:hidden">
        <h2 id="single-recent-title" className="px-3 py-2 text-xs text-zinc-400">Recent files</h2>
        <RecentFiles/>
      </aside>
      <section id="single-editor" className="flex min-w-0 flex-1 flex-col">
        <div id="single-actions" className="flex items-center gap-2 border-b border-zinc-800 px-3 py-1">
          <FileIcon id="single-icon" path={path}/>
          <span id="single-name" className="flex-1 truncate">{dirty ? "● " : ""}{fileName(path)}</span>
          <button id="single-reload" className={action} onClick={() => void refreshFile(path,true)}>Reload</button>
          <button id="single-save" disabled={!dirty || doc.saving} className={action} onClick={() => void saveFile(path)}>Save</button>
        </div>
        {doc.error && <p id="single-error" className="p-3 text-amber-300">{doc.error}</p>}
        {proposal && <div id="single-review" className="flex items-center gap-2 bg-sky-950 p-2 text-xs">
          <span id="single-review-title" className="flex-1">Replace entire file with chat code block?</span>
          {reviewing
            ? <button id="single-apply" className={action} onClick={apply}>Apply to draft</button>
            : <button id="single-review-open" className={action} onClick={() => setReview(proposal.text)}>Review diff</button>}
          <button id="single-dismiss" className={action} onClick={() => { updateFile(path, {proposal: undefined}); setReview(null); }}>Dismiss</button>
        </div>}
        {reviewing && <FileDiff before={doc.draft} after={proposal.text}/>}
        {media ? <Media key={path} path={path} mtime={doc.file.mtimeMs}/> : doc.file.binary || doc.file.tooLarge ?
          <p id="single-unsupported" className="p-4">This binary or oversized file cannot be edited or sent as text.</p> : !reviewing && <TextEditor key={path} path={path}/>}
      </section>
      <aside id="single-chat" className="flex w-[38%] min-w-80 flex-col border-l border-zinc-800">
        <div id="single-context" className="border-b border-zinc-800 p-3 text-xs text-zinc-400">
          <strong id="single-context-name" className="block truncate text-sky-300">{fileName(path)} · {dirty ? "Unsaved edits" : "Saved file"}</strong>
          Only this file is shared. File chat uses AI Chat without agent tools.
          {media ? " Requires a compatible model. Limit 20 MB." : doc.draft.length > 80000 ? " Only the first 80,000 characters are included." : ""}
        </div>
        <AiChatPanel project={"standalone:" + path} visible instance="single" onOpenSettings={() => { leaveFile(); settings(); }}/>
      </aside>
    </main>
  </div>;
}
