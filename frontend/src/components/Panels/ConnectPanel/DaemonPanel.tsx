import { useEffect, useRef } from "react";
import { DaemonPanel as HostPanel } from "../../../../../companion/src/components/DaemonPanel";
import { WorkspaceUI, type EditorProps } from "../../../../../companion/src/components/WorkspaceFiles";
import { monaco, setupMonaco } from "@/lib/monaco/setup";
import { watchEditorSize } from "@/lib/monaco/layout";
import { MONACO_THEME } from "@/lib/monaco/theme";
import { Button } from "../../Button";

// Never register host files in local documents, language services, task stores
// or the filesystem opener. Even the model URI has no local path.
function RemoteEditor(props: EditorProps) {
  const element = useRef<HTMLDivElement>(null);
  const current = useRef(props);
  const replacing = useRef(false);
  current.current = props;
  const modelRef = useRef<ReturnType<typeof monaco.editor.createModel> | null>(null);
  const editorRef = useRef<ReturnType<typeof monaco.editor.create> | null>(null);
  const { id, host, workspace, path, value, writable } = props;
  useEffect(() => {
    setupMonaco();
    const uri = monaco.Uri.from({
      scheme: "ce-ade-remote", authority: host,
      path: "/" + workspace + "/" + crypto.randomUUID() + "/" + encodeURIComponent(path),
    });
    const model = monaco.editor.createModel(current.current.value, "plaintext", uri);
    modelRef.current = model;
    const editor = monaco.editor.create(element.current!, {
      model, theme: MONACO_THEME, readOnly: !current.current.writable, links: false, contextmenu: false, ariaLabel: "Remote file " + path,
      minimap: { enabled: false }, wordBasedSuggestions: "off", quickSuggestions: false,
      dragAndDrop: false, wordWrap: "on", lineNumbersMinChars: 2, fontSize: 13,
      scrollBeyondLastLine: false, formatOnPaste: false, formatOnType: false,
    });
    editorRef.current = editor;
    const stop = watchEditorSize(editor, element.current!);
    const listener = model.onDidChangeContent(() => {
      if (replacing.current) return;
      const text = model.getValue(undefined, true);
      if (text !== current.current.value) current.current.change(text);
    });
    return () => {
      stop();
      listener.dispose();
      editor.dispose();
      editorRef.current = null;
      model.dispose();
      modelRef.current = null;
    };
  }, [host, workspace, path]);
  useEffect(() => {
    editorRef.current?.updateOptions({ readOnly: !writable });
  }, [writable]);
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !props.reveal) return;
    editor.setPosition({ lineNumber: props.reveal.line, column: 1 });
    editor.revealLineInCenter(props.reveal.line);
    editor.focus();
  }, [props.reveal]);
  useEffect(() => {
    const model = modelRef.current;
    if (model && model.getValue(undefined, true) !== value) {
      replacing.current = true;
      try {
        // Monaco stores the BOM outside the editable range. A change to the
        // encoding or line endings requires rebuilding that part of the model.
        const before = model.getValue(undefined, true);
        if (before.startsWith("\uFEFF") !== value.startsWith("\uFEFF") ||
            (value.includes("\n") && (value.includes("\r\n") ? "\r\n" : "\n") !== model.getEOL())) {
          model.setValue(value);
        } else {
          model.pushStackElement();
          model.pushEditOperations([], [{ range: model.getFullModelRange(), text: value.replace(/^\uFEFF/, "") }], () => null);
          model.pushStackElement();
        }
      } finally { replacing.current = false; }
    }
  }, [value]);
  return <div id={id} ref={element} className="h-[44vh] min-h-40 overflow-hidden rounded border border-zinc-700"
    onKeyDownCapture={e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        e.stopPropagation();
        current.current.save();
      }
    }}/>;
}

const desktop = { Button, Editor: RemoteEditor, mobile: false };

export function DaemonPanel({ wide, ...props }: React.ComponentProps<typeof HostPanel> & { wide?: boolean }) {
  return <WorkspaceUI.Provider value={{ ...desktop, wide }}><HostPanel {...props}/></WorkspaceUI.Provider>;
}
