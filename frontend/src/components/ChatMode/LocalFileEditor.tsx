import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useChatEditorAppearance } from "@/lib/chat-appearance";
import { Play, X } from "lucide-react";
import { fileName, isPdfPath, isImagePath } from "@/lib/paths";
import { readBinaryFile } from "@/lib/workbench-client";
import { openChange } from "@/lib/git-client";
import { readState, writeState } from "@/lib/workspace-state";
import { useChatSession } from "./Conversation/ChatModeSession";
import { useSettings } from "@/lib/stores/settings";
import { dirtyFile, temporaryFiles, workspaceFiles } from "@/lib/standalone";
import { monaco, setupMonaco } from "@/lib/monaco/setup";
import { BASE_EDITOR_OPTIONS, editorOptions } from "@/lib/monaco/options";
import { MONACO_THEME } from "@/lib/monaco/theme";
import { FileIcon } from "../Editor/FileIcon";
import { PdfPreview } from "../Editor/PdfPreview";

import type { SearchHit } from "../../../../types/workbench";

type Reveal = { target?: SearchHit; onReveal?: () => void };

const action = "rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-40";
const fileUri = (path: string, temporary: boolean) => monaco.Uri.from({ scheme: temporary ? "temporary" : "standalone", path: "/" + path.replaceAll("\\", "/") });

const temporaryViews = new Map<string, monaco.editor.ICodeEditorViewState | null>();

for (const session of [workspaceFiles, temporaryFiles]) {
  const stopModels = session.useFiles.subscribe((state, old) => {
    if (state.docs === old.docs) return;
    for (const [path, previous] of old.docs) {
      const next = state.docs.get(path);
      if (next?.file === previous.file) continue;
      const model = monaco.editor.getModel(fileUri(path, session === temporaryFiles));
      if (!next) {
        if (session === temporaryFiles) temporaryViews.delete(path);
        model?.dispose();
      } else if (model && model.getValue() !== next.draft) model.setValue(next.draft);
    }
  });
  import.meta.hot?.dispose(stopModels);
}

function TextEditor({ path, temporary, target, onReveal }: Reveal & {path: string; temporary: boolean}) {
  const { useFiles, saveFile, updateFile } = temporary ? temporaryFiles : workspaceFiles;
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  useLayoutEffect(() => {
    setupMonaco();
    const doc = useFiles.getState().docs.get(path)!;
    const uri = fileUri(path, temporary);
    const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(doc.draft, undefined, uri);
    if (model.getValue() !== doc.draft) model.setValue(doc.draft);
    const editor = monaco.editor.create(host.current!, {
      ...BASE_EDITOR_OPTIONS, ...editorOptions(useSettings.getState().editor, undefined, path),
      model, theme: MONACO_THEME, automaticLayout: true,
    });
    instance.current = editor;
    const key = "file-view:" + path;
    const view = temporary ? temporaryViews.get(path) : readState<ReturnType<typeof editor.saveViewState>>(key, null);
    if (view) editor.restoreViewState(view);
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveFile(path));
    const changed = editor.onDidChangeModelContent(() => updateFile(path, { draft: model.getValue() }));
    const remember = () => {
      if (temporary) temporaryViews.set(path, editor.saveViewState());
      else writeState(key, editor.saveViewState());
    };
    const scroll = editor.onDidScrollChange(remember);
    const cursor = editor.onDidChangeCursorPosition(remember);
    editor.focus();
    return () => {
      changed.dispose();
      scroll.dispose();
      cursor.dispose();
      instance.current = null;
      editor.dispose();
    };
  }, [path, temporary, useFiles, saveFile, updateFile]);
  useLayoutEffect(() => {
    const editor = instance.current;
    if (!editor || !target) return;
    const { line, column, ranges } = target;
    const length = ranges.length ? ranges[0][1] - ranges[0][0] : 0;
    editor.setSelection({ startLineNumber: line, endLineNumber: line, startColumn: column, endColumn: column + length });
    editor.revealLineInCenter(line);
    editor.focus();
    onReveal?.();
  }, [target, onReveal]);
  useChatEditorAppearance(instance, path, temporary);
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

export function FileDiff({ before, after, id = "single-diff" }: { before: string; after: string; id?: string }) {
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
  return <div id={id} className="min-h-0 flex-1" ref={host}/>;
}

export function LocalFileEditor({ path, close, run, agentMode = false, temporary = false, target, onReveal }: Reveal & { path: string; temporary?: boolean; agentMode?: boolean; close: () => void; run?: () => void }) {
  const { useFiles, refreshFile, saveFile, updateFile } = temporary ? temporaryFiles : workspaceFiles;
  const doc = useFiles(s => s.docs.get(path));
  const { useAiChat } = useChatSession();
  const conversation = useAiChat(s => s.conversation?.id);
  const [review, setReview] = useState<string | null>(null);
  const media = isPdfPath(path) || isImagePath(path);
  useEffect(() => {
    const focus = () => void refreshFile(path);
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [path, refreshFile]);
  if (!doc) return null;
  const dirty = dirtyFile(doc);
  const proposal = !temporary && !agentMode && doc.proposal && doc.proposal.conversation === conversation && doc.proposal.snapshot === doc.draft && !doc.error ? doc.proposal : null;
  const reviewing = proposal && review === proposal.text;
  const apply = () => {
    const model = monaco.editor.getModel(fileUri(path, temporary));
    if (!proposal || !model || model.getValue() !== proposal.snapshot) return;
    model.pushStackElement();
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: proposal.text }], () => null);
    model.pushStackElement();
    updateFile(path, { draft: model.getValue(), proposal: undefined });
    setReview(null);
  };
  return (
    <section id={agentMode ? "agent-file-editor" : "local-chat-editor"} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div id="single-actions" className="flex items-center gap-2 border-b border-zinc-800 px-3 py-1">
        <FileIcon id="single-icon" path={path}/>
        <span id="single-name" className="flex-1 truncate">{dirty ? "● " : ""}{fileName(path)}</span>
        {!temporary && <button id="single-run" type="button" title="Run file" aria-label="Run file" disabled={!run} onClick={run} className={action}>
          <Play id="single-run-icon" size={15} />
        </button>}
        <button id="single-reload" className={action} onClick={() => void refreshFile(path,true)}>Reload</button>
        <button id="single-save" disabled={!dirty || doc.saving} className={action} onClick={() => void saveFile(path)}>Save</button>
        <button id="single-close-file" aria-label="Close file" disabled={doc.saving} onClick={close} className={action}><X id="single-close-file-icon" size={14} /></button>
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
        <p id="single-unsupported" className="p-4">This binary or oversized file cannot be edited or sent as text.</p> : !reviewing && <TextEditor key={path} target={target} onReveal={onReveal} path={path} temporary={temporary}/>}
    </section>
  );
}
