import { useEffect, useRef, useState } from "react";
import type { editor } from "monaco-editor";
import { cn } from "../../lib/cn";
import { watchEditorSize } from "../../lib/monaco/layout";
import { BASE_EDITOR_OPTIONS, editorOptions } from "../../lib/monaco/options";
import { monaco, setupMonaco } from "../../lib/monaco/setup";
import { MONACO_THEME } from "../../lib/monaco/theme";
import { joinPath } from "../../lib/paths";
import type { SkillEditorTab } from "../../lib/stores/editor";
import { useSettings } from "../../lib/stores/settings";
import { useZoomLevel } from "../../lib/zoom";
import { onSkillWritten, useSkills } from "../../lib/stores/skills";
import { domId, messageOf } from "../../lib/tree";
import { readTextFile, writeTextFile } from "../../lib/workbench-client";
import type { LineEnding, TextEncoding } from "../../../../types/workbench";

type FileState = {
  status: "loading" | "ready" | "binary" | "missing" | "error";
  encoding: TextEncoding;
  eol: LineEnding;
  mtimeMs: number;
  dirty: boolean;
  saving: boolean;
  conflict: boolean;
  error: string | null;
};

const START: FileState = { status: "loading", encoding: "utf-8", eol: "lf", mtimeMs: 0, dirty: false, saving: false, conflict: false, error: null };

/** Edits a file under the settings folder's `skills` folder. Project skill files open as normal file tabs instead. */
export function SkillFileEditor({ tab, focused }: { tab: SkillEditorTab; focused: boolean }) {
  const scope = domId("skill-file", tab.id);
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const modelRef = useRef<editor.ITextModel | null>(null);
  const savedVersion = useRef(0);
  const fileRef = useRef<FileState>(START);
  const timer = useRef<number | null>(null);
  const [file, setFileState] = useState<FileState>(START);
  const settings = useSettings((state) => state.editor);
  const zoom = useZoomLevel();

  const setFile = (patch: Partial<FileState>) => {
    fileRef.current = { ...fileRef.current, ...patch };
    setFileState(fileRef.current);
  };

  const save = async (force = false) => {
    const model = modelRef.current;
    const current = fileRef.current;
    if (!model || current.status !== "ready" || current.saving) return;
    if (!current.dirty && !force) return;
    const version = model.getAlternativeVersionId();
    setFile({ saving: true });
    try {
      const result = await writeTextFile({
        project: tab.root,
        path: tab.path,
        text: model.getValue(monaco.editor.EndOfLinePreference.LF),
        encoding: current.encoding,
        eol: current.eol,
        expectedMtimeMs: force ? null : current.mtimeMs,
      });
      if (result.conflict) {
        setFile({ saving: false, conflict: true });
        return;
      }
      savedVersion.current = version;
      setFile({ saving: false, conflict: false, error: null, mtimeMs: result.mtimeMs, dirty: model.getAlternativeVersionId() !== version });
      if (tab.path.split("/").pop() === "SKILL.md") void useSkills.getState().refresh();
    } catch (caught) {
      setFile({ saving: false, error: messageOf(caught) });
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  const load = async () => {
    try {
      const read = await readTextFile(tab.root, tab.path);
      if (read.binary || read.tooLarge) {
        setFile({ status: "binary", error: null });
        return;
      }
      const uri = monaco.Uri.file(joinPath(tab.root, tab.path));
      const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(read.text, undefined, uri);
      if (model.getValue() !== read.text) model.setValue(read.text);
      model.setEOL(read.eol === "crlf" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
      modelRef.current = model;
      savedVersion.current = model.getAlternativeVersionId();
      editorRef.current?.setModel(model);
      setFile({ status: "ready", encoding: read.encoding, eol: read.eol, mtimeMs: read.mtimeMs, dirty: false, conflict: false, error: null });
    } catch (caught) {
      const message = messageOf(caught);
      setFile({ status: /does not exist|cannot find|not found|os error 2|os error 3/i.test(message) ? "missing" : "error", error: message });
    }
  };

  useEffect(() => {
    setupMonaco();
    const host = hostRef.current;
    if (!host) return;
    fileRef.current = START;
    setFileState(START);
    const instance = monaco.editor.create(host, {
      ...BASE_EDITOR_OPTIONS,
      ...editorOptions(useSettings.getState().editor, undefined, tab.path),
      model: null,
      theme: MONACO_THEME,
    });
    editorRef.current = instance;
    const stopLayout = watchEditorSize(instance, host);
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveRef.current());
    const blur = instance.onDidBlurEditorText(() => {
      if (useSettings.getState().editor.autoSave === "onFocusChange") void saveRef.current();
    });
    const unsubscribe = onSkillWritten(({ root, path, text, mtimeMs }) => {
      if (tab.root !== root || tab.path !== path) return;
      const model = modelRef.current;
      if (!model || fileRef.current.dirty || fileRef.current.saving) return;
      const view = instance.saveViewState();
      model.setValue(text);
      savedVersion.current = model.getAlternativeVersionId();
      setFile({ dirty: false, mtimeMs, conflict: false });
      if (view) instance.restoreViewState(view);
    });
    let change: { dispose(): void } | null = null;
    void load().then(() => {
      const model = modelRef.current;
      if (!model || editorRef.current !== instance) return;
      change = model.onDidChangeContent(() => {
        const dirty = model.getAlternativeVersionId() !== savedVersion.current;
        if (dirty !== fileRef.current.dirty) setFile({ dirty });
        const { autoSave, autoSaveDelay } = useSettings.getState().editor;
        if (autoSave !== "afterDelay") return;
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          timer.current = null;
          void saveRef.current();
        }, Math.max(200, autoSaveDelay));
      });
    });
    return () => {
      unsubscribe();
      stopLayout();
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      if (fileRef.current.dirty) void saveRef.current();
      blur.dispose();
      change?.dispose();
      instance.setModel(null);
      instance.dispose();
      editorRef.current = null;
      const model = modelRef.current;
      modelRef.current = null;
      if (model && !fileRef.current.dirty) model.dispose();
    };
  }, [tab.root, tab.path]);

  useEffect(() => {
    editorRef.current?.updateOptions(editorOptions(settings, zoom, tab.path));
  }, [settings, zoom, tab.path]);

  useEffect(() => {
    if (focused && file.status === "ready") editorRef.current?.focus();
  }, [focused, file.status]);

  const shown = joinPath(tab.root, tab.path);
  const notice =
    file.status === "missing"
      ? "This file is no longer in the skills folder. It may have been moved or deleted."
      : file.status === "binary"
        ? "This file is binary or too large to edit here."
        : file.status === "error"
          ? (file.error ?? "Could not open this file.")
          : null;

  return (
    <div id={scope} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div id={`${scope}-bar`} className="flex h-7 shrink-0 items-center gap-2 border-b border-zinc-800 px-3 text-[11px] text-zinc-500">
        <span id={`${scope}-path`} className="min-w-0 flex-1 truncate" title={shown}>
          {shown}
        </span>
        {file.conflict ? (
          <>
            <span id={`${scope}-conflict`} className="text-amber-300">
              Changed on disk since it was opened.
            </span>
            <button id={`${scope}-reload`} type="button" onClick={() => void load()} className="rounded px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-800">
              Reload
            </button>
            <button id={`${scope}-overwrite`} type="button" onClick={() => void save(true)} className="rounded px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-800">
              Overwrite
            </button>
          </>
        ) : file.error && file.status === "ready" ? (
          <span id={`${scope}-error`} className="truncate text-red-300" title={file.error}>
            {file.error}
          </span>
        ) : (
          <span id={`${scope}-state`} className={cn(file.dirty && "text-amber-300")}>
            {file.saving ? "Saving…" : file.dirty ? "Unsaved" : file.status === "ready" ? "Saved" : ""}
          </span>
        )}
        <button
          id={`${scope}-save`}
          type="button"
          disabled={file.status !== "ready" || !file.dirty || file.saving}
          onClick={() => void save()}
          title="Save (Ctrl+S)"
          className="rounded px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 disabled:hover:bg-transparent"
        >
          Save
        </button>
      </div>
      {notice ? (
        <div id={`${scope}-notice`} className="flex flex-1 items-center justify-center px-6 text-center text-xs text-zinc-500">
          {notice}
        </div>
      ) : null}
      <div id={`${scope}-host`} ref={hostRef} className={cn("min-h-0 min-w-0 flex-1", notice && "hidden")} />
    </div>
  );
}
