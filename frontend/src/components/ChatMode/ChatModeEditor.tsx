import { useSuggestionsDisabled } from "@/lib/use-suggestions-disabled";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Play, Save, Sparkles, X } from "lucide-react";
import { monaco, setupMonaco } from "@/lib/monaco/setup";
import { attachCompletions } from "@/lib/monaco/inline-completion";
import { MONACO_THEME } from "@/lib/monaco/theme";
import { BASE_EDITOR_OPTIONS, editorOptions } from "@/lib/monaco/options";
import { watchEditorSize } from "@/lib/monaco/layout";
import { useChatEditorAppearance } from "@/lib/chat-appearance";
import { useSettings } from "@/lib/stores/settings";
import { chatModeRequest } from "@/lib/git-client";
import { joinPath, projectKey } from "@/lib/paths";
import { fileRunCommand } from "@/lib/run-file";
import { messageOf } from "@/lib/tree";
import { TerminalPanelView } from "../Panels/TerminalPanel/TerminalPanelView";

export type ChatDocument = {
  id: string;
  runner?: ReturnType<typeof fileRunCommand> & { id: string };
  image?: string; directory?: string; project: string; name: string; original: string; text: string;
  saving?: boolean;
  cancelAutoSave?: () => () => void;
  confirmingClose?: boolean;
  queuedSave?: () => void;
  instance?: monaco.editor.IStandaloneCodeEditor;
};

type Props = {
  suffix?: string;
  folder: string;
  doc: ChatDocument;
  changed: () => void;
  visible: boolean;
  close: () => void;
  error: (message: string) => void;
};

export function ChatModeEditor({ folder, doc, changed, visible, close, error, suffix = "" }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const dirty = doc.text !== doc.original;
  const saving = doc.saving;

  const instanceRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const { directory } = doc;
  const settings = useSettings(state => state.editor);
  const root = directory ? projectKey(directory) : "";
  const disabled = useSuggestionsDisabled(directory);
  const suggestions = !!root && settings.completionEnabled && !disabled;

  function autoSave() {
    if (doc.confirmingClose) return;
    if (doc.saving) doc.queuedSave = autoSave;
    else void save();
  }

  function scheduleAutoSave() {
    doc.cancelAutoSave?.();
    const { autoSave: mode, autoSaveDelay } = useSettings.getState().editor;
    if (mode !== "afterDelay" || (!doc.saving && doc.text === doc.original)) return;
    // Only the selected tab mounts an editor. Keep the timer with the open document.
    const timer = window.setTimeout(() => {
      doc.cancelAutoSave = undefined;
      if (useSettings.getState().editor.autoSave === "afterDelay") autoSave();
    }, Math.max(200, autoSaveDelay));
    doc.cancelAutoSave = () => {
      window.clearTimeout(timer);
      doc.cancelAutoSave = undefined;
      return scheduleAutoSave;
    };
  }

  async function save() {
    if (doc.saving) return false;
    doc.cancelAutoSave?.();
    if (doc.text === doc.original) return true;
    doc.saving = true;
    changed();
    try {
      if (useSettings.getState().editor.formatOnSave) {
        const action = doc.instance?.getAction("editor.action.formatDocument");
        if (action?.isSupported()) {
          try { await action.run(); } catch { /* Save as typed if formatting fails. */ }
        }
      }
      doc.cancelAutoSave?.();
      const { project, name, original, text } = doc;
      if (text === original) return true;
      await chatModeRequest(folder, { kind: "saveFile", project, name: "files/" + name, original, text });
      doc.original = text;
      return true;
    } catch (e) {
      doc.queuedSave = undefined;
      doc.cancelAutoSave?.();
      error(String(e));
      return false;
    } finally {
      doc.saving = false;
      const queued = doc.queuedSave;
      doc.queuedSave = undefined;
      changed();
      queued?.();
    }
  }

  async function toggleSuggestions() {
    const { editor, saveEditor } = useSettings.getState();
    try { await saveEditor({ ...editor, completionEnabled: !editor.completionEnabled }); }
    catch (caught) { error(String(caught)); }
  }

  async function runFile() {
    const instance = instanceRef.current;
    if (!directory || !instance || doc.saving || !visible) return;
    try {
      const run = fileRunCommand(directory, joinPath(directory, doc.name), instance.getModel()?.getLanguageId());
      if (await save() && instanceRef.current === instance && doc.text === doc.original) {
        doc.runner = { ...run, id: crypto.randomUUID() };
        changed();
      }
    } catch (caught) { error(messageOf(caught)); }
  }

  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    setupMonaco();
    const uri = directory
      ? monaco.Uri.file(joinPath(directory, doc.name)).with({ fragment: "chat-mode" })
      : monaco.Uri.from({ scheme: "chat-mode", path: `/${doc.project}/${doc.name}` });
    const model = monaco.editor.createModel(doc.text, undefined, uri);
    const instance = monaco.editor.create(node, {
      ...BASE_EDITOR_OPTIONS, ...editorOptions(useSettings.getState().editor, undefined, doc.name),
      theme: MONACO_THEME, model,
    });
    const resize = watchEditorSize(instance, node);
    instanceRef.current = instance;
    doc.instance = instance;
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
    instance.onDidBlurEditorText(() => {
      if (useSettings.getState().editor.autoSave === "onFocusChange") autoSave();
    });
    instance.onDidChangeModelContent(() => {
      const wasDirty = doc.text !== doc.original;
      doc.text = model.getValue();
      scheduleAutoSave();
      if (wasDirty !== (doc.text !== doc.original)) changed();
    });
    return () => {
      doc.instance = undefined;
      instanceRef.current = null;
      resize();
      instance.dispose();
      model.dispose();
    };
  }, [doc, doc.name, directory]);
  useChatEditorAppearance(instanceRef, doc.name);

  useEffect(() => {
    const instance = instanceRef.current;
    if (instance && directory && visible) return attachCompletions(instance, directory, settings);
  }, [doc, doc.name, directory, settings, visible]);

  return <section id={"chat-mode-editor" + suffix} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div id={"chat-editor-header" + suffix} className="flex h-9 shrink-0 items-center gap-2 border-b border-zinc-800 px-3 text-xs">
      <span id={"chat-document-name" + suffix} className="flex-1 truncate">{dirty && "● "}{doc.name}</span>
      {!doc.image && <>
        <button id={"chat-editor-suggestions" + suffix} type="button" aria-pressed={suggestions} aria-label="AI inline suggestions"
          title={disabled ? "Disabled by * in .ce-ade/ignore/.suggestionignore" : settings.completionModel ? "Toggle AI inline suggestions for all projects" : "Choose an inline completion model in Settings under Editor"}
          disabled={disabled || !root || !settings.completionModel} onClick={() => void toggleSuggestions()}
          className="rounded p-1 text-zinc-400 aria-pressed:text-sky-300 disabled:opacity-40"><Sparkles id={"chat-suggestions-icon" + suffix} size={15} /></button>
        <button id={"chat-editor-run" + suffix} type="button" aria-label="Run file" title="Run file"
          disabled={!directory || saving} onClick={() => void runFile()}
          className="rounded p-1 text-zinc-400 hover:text-zinc-100 disabled:opacity-40"><Play id={"chat-run-icon" + suffix} size={15} /></button>
      </>}
      <button id={"chat-editor-save" + suffix} title="Save (Ctrl+S)" disabled={!dirty || saving} onClick={() => void save()} className="flex items-center gap-1 disabled:opacity-40"><Save id={"chat-save-icon" + suffix} size={14} />Save</button>
      <button id={"chat-editor-close" + suffix} aria-label="Close file" disabled={saving} onClick={close}><X id={"chat-editor-x" + suffix} size={15} /></button>
    </div>
    {doc.image ? <img id={"chat-file-preview" + suffix} src={doc.image} alt={doc.name} className="min-h-0 flex-1 object-contain p-3" />
      : <div id={"chat-editor-host" + suffix} ref={host} className="min-h-0 flex-1" />}
  </section>;
}

// Keep the PTY mounted when another file takes over the Monaco editor.
export function ChatModeRunner({ doc, visible, changed, error }: Pick<Props, "doc" | "visible" | "changed" | "error">) {
  const [height, setHeight] = useState(33);
  const run = doc.runner;
  if (!run) return null;
  const resize = (percent: number) => setHeight(Math.max(15, Math.min(80, Math.round(percent))));
  return <section id={`chat-runner-${run.id}`} className={visible ? "flex min-h-0 shrink-0 flex-col" : "hidden"}
    style={{ height: height + "%" }}>
    <div id={`chat-runner-resize-${run.id}`} role="separator" aria-label="Terminal height" tabIndex={0}
      aria-orientation="horizontal" aria-valuenow={height} aria-valuemin={15} aria-valuemax={80}
      className="h-1 shrink-0 cursor-row-resize touch-none bg-zinc-800 hover:bg-sky-500 focus-visible:bg-sky-500"
      onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const bounds = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
        if (bounds?.height) resize(100 * (bounds.bottom - event.clientY) / bounds.height);
      }}
      onDoubleClick={() => setHeight(33)}
      onKeyDown={event => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        resize(height + (event.key === "ArrowUp" ? 5 : -5));
      }} />
    <div id={`chat-runner-header-${run.id}`} className="flex h-7 shrink-0 items-center gap-2 px-3 text-xs">
      <span id={`chat-runner-title-${run.id}`} className="flex-1 truncate">{run.title}</span>
      <button id={`chat-runner-close-${run.id}`} type="button" aria-label="Close run terminal"
        onClick={() => { doc.runner = undefined; changed(); doc.instance?.focus(); }}>
        <X id={`chat-runner-x-${run.id}`} size={15} />
      </button>
    </div>
    <TerminalPanelView key={run.id} terminalKey={run.id} cwd={run.cwd} command={run.command}
      visible={visible} focusNonce={0} clearNonce={0} onOpened={() => {}} onExit={() => {}} onError={error} />
  </section>;
}
