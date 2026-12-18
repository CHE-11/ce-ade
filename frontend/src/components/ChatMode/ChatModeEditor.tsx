import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { Play, Save, Sparkles, X } from "lucide-react";
import { monaco, setupMonaco } from "@/lib/monaco/setup";
import { attachCompletions } from "@/lib/monaco/inline-completion";
import { MONACO_THEME } from "@/lib/monaco/theme";
import { BASE_EDITOR_OPTIONS, editorOptions } from "@/lib/monaco/options";
import { watchEditorSize } from "@/lib/monaco/layout";
import { useSettings } from "@/lib/stores/settings";
import { chatModeRequest } from "@/lib/git-client";
import { joinPath, projectKey } from "@/lib/paths";
import { fileRunCommand } from "@/lib/run-file";
import { messageOf } from "@/lib/tree";
import type { ChatTerminal } from "./ChatToolTabs";

export type ChatDocument = { image?: string; directory?: string; project: string; name: string; original: string; text: string };
export type ChatModeEditorHandle = { run: () => void };

type Props = {
  folder: string;
  doc: ChatDocument;
  width: number;
  visible: boolean;
  close: () => void;
  error: (message: string) => void;
  ref?: Ref<ChatModeEditorHandle>;
  onRun: (run: ChatTerminal) => void;
};

export function ChatModeEditor({ folder, doc, width, visible, close, error, ref, onRun }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [dirty, setDirty] = useState(doc.text !== doc.original);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const instanceRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const { directory } = doc;
  const settings = useSettings(state => state.editor);
  const root = directory ? projectKey(directory) : "";
  const suggestions = !!root && settings.completionProjects.includes(root);

  async function save() {
    if (savingRef.current) return false;
    if (doc.text === doc.original) return true;
    const { project, name, original, text } = doc;
    savingRef.current = true;
    setSaving(true);
    try {
      await chatModeRequest(folder, { kind: "saveFile", project, name, original, text });
      doc.original = text;
      setDirty(doc.text !== text);
      return true;
    } catch (e) {
      error(String(e));
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function toggleSuggestions() {
    const { editor, saveEditor } = useSettings.getState();
    const completionProjects = editor.completionProjects.includes(root)
      ? editor.completionProjects.filter(path => path !== root) : [...editor.completionProjects, root];
    try { await saveEditor({ ...editor, completionProjects }); }
    catch (caught) { error(String(caught)); }
  }

  async function runFile() {
    const instance = instanceRef.current;
    if (!directory || !instance || savingRef.current || !visible) return;
    try {
      const run = fileRunCommand(directory, joinPath(directory, doc.name), instance.getModel()?.getLanguageId());
      if (await save() && instanceRef.current === instance && doc.text === doc.original) onRun(run);
    } catch (caught) { error(messageOf(caught)); }
  }

  useImperativeHandle(ref, () => ({ run: () => void runFile() }));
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
      theme: MONACO_THEME, model, minimap: { enabled: false },
    });
    const resize = watchEditorSize(instance, node);
    instanceRef.current = instance;
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
    instance.onDidChangeModelContent(() => {
      doc.text = model.getValue();
      setDirty(doc.text !== doc.original);
    });
    return () => { instanceRef.current = null; resize(); instance.dispose(); model.dispose(); };
  }, [doc, directory]);

  useEffect(() => {
    const instance = instanceRef.current;
    if (instance && directory && visible) return attachCompletions(instance, directory, settings);
  }, [doc, directory, settings, visible]);

  return <section id="chat-mode-editor" style={{ width }} className="flex max-w-[48%] shrink-0 flex-col border-l border-zinc-800">
    <div id="chat-editor-header" className="flex h-9 items-center gap-2 border-b border-zinc-800 px-3 text-xs">
      <span id="chat-document-name" className="flex-1 truncate">{dirty && "● "}{doc.name}</span>
      {!doc.image && <>
        <button id="chat-editor-suggestions" type="button" aria-pressed={suggestions} aria-label="AI inline suggestions"
          title={settings.completionModel ? "Toggle AI inline suggestions" : "Choose an inline completion model in Settings under Editor"}
          disabled={!root || !settings.completionModel} onClick={() => void toggleSuggestions()}
          className="rounded p-1 text-zinc-400 aria-pressed:text-sky-300 disabled:opacity-40"><Sparkles id="chat-suggestions-icon" size={15} /></button>
        <button id="chat-editor-run" type="button" aria-label="Run file" title="Run file"
          disabled={!directory || saving} onClick={() => void runFile()}
          className="rounded p-1 text-zinc-400 hover:text-zinc-100 disabled:opacity-40"><Play id="chat-run-icon" size={15} /></button>
      </>}
      <button id="chat-editor-save" title="Save (Ctrl+S)" disabled={!dirty || saving} onClick={() => void save()} className="flex items-center gap-1 disabled:opacity-40"><Save id="chat-save-icon" size={14} />Save</button>
      <button id="chat-editor-close" aria-label="Close file" disabled={saving} onClick={close}><X id="chat-editor-x" size={15} /></button>
    </div>
    {doc.image ? <img id="chat-file-preview" src={doc.image} alt={doc.name} className="min-h-0 flex-1 object-contain p-3" />
      : <div id="chat-editor-host" ref={host} className="min-h-0 flex-1" />}
  </section>;
}
