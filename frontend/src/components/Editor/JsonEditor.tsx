import type { editor } from "monaco-editor";
import { useEffect, useRef } from "react";
import { cn } from "../../lib/cn";
import { DEFAULT_EDITOR_FONT } from "../../lib/monaco/options";
import { monaco, setupMonaco } from "../../lib/monaco/setup";
import { MONACO_THEME } from "../../lib/monaco/theme";

type Props = {
  id: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  height?: number;
  onChange: (value: string) => void;
};

/** A small Monaco editor for a JSON setting, with validation squiggles. */
export function JsonEditor({ id, value, placeholder, disabled = false, height = 140, onChange }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    setupMonaco();
    const model = monaco.editor.createModel(value, "json", monaco.Uri.parse(`inmemory://ce-ade/${id}.json`));
    const instance = monaco.editor.create(host, {
      model,
      theme: MONACO_THEME,
      automaticLayout: true,
      minimap: { enabled: false },
      lineNumbers: "off",
      folding: false,
      glyphMargin: false,
      lineDecorationsWidth: 6,
      scrollBeyondLastLine: false,
      renderLineHighlight: "none",
      overviewRulerLanes: 0,
      fontFamily: DEFAULT_EDITOR_FONT,
      fontSize: 12,
      tabSize: 2,
      padding: { top: 6, bottom: 6 },
      readOnly: disabled,
      placeholder,
    });
    editorRef.current = instance;
    const listener = model.onDidChangeContent(() => onChangeRef.current(model.getValue()));
    return () => {
      listener.dispose();
      instance.dispose();
      model.dispose();
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    const model = editorRef.current?.getModel();
    if (model && model.getValue() !== value) model.setValue(value);
  }, [value]);

  useEffect(() => {
    editorRef.current?.updateOptions({ readOnly: disabled });
  }, [disabled]);

  return <div id={id} ref={hostRef} style={{ height }} className={cn("overflow-hidden rounded-md border border-zinc-700 bg-zinc-950 focus-within:border-sky-500", disabled && "opacity-50")} />;
}
