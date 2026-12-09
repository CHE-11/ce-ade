import { useEffect, useRef, useState } from "react";
import type { editor } from "monaco-editor";
import { attachToAgent } from "../../lib/agent-context";
import { GitGutter } from "../../lib/monaco/git-gutter";
import { loadDocument, saveAllOnBlur } from "../../lib/monaco/documents";
import { BASE_EDITOR_OPTIONS, editorOptions } from "../../lib/monaco/options";
import { monaco, setupMonaco } from "../../lib/monaco/setup";
import { MONACO_THEME } from "../../lib/monaco/theme";
import { repoForPath } from "../../lib/paths";
import { useAgents } from "../../lib/stores/agents";
import { useEditor, type FileTab } from "../../lib/stores/editor";
import { useSettings } from "../../lib/stores/settings";
import { headFile } from "../../lib/workbench-client";

const viewStates = new Map<string, editor.ICodeEditorViewState>();
let lastFocused: editor.ICodeEditor | null = null;

type Props = {
  project: string;
  groupId: string;
  tab: FileTab;
  focused: boolean;
  repos: string[];
  /** Changes when commits or checkouts may have moved HEAD. */
  gitToken: string;
};

/** One Monaco editor per editor group. Switching tabs swaps models and keeps each tab's scroll and selection. */
export function CodeEditor({ project, groupId, tab, focused, repos, gitToken }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const gutterRef = useRef<GitGutter | null>(null);
  const tabRef = useRef(tab);
  const focusedRef = useRef(focused);
  const [modelPath, setModelPath] = useState<string | null>(null);
  const settings = useSettings((state) => state.editor);
  const reveal = useEditor((state) => state.reveal);
  tabRef.current = tab;
  focusedRef.current = focused;

  useEffect(() => {
    setupMonaco();
    const host = hostRef.current;
    if (!host) return;
    const instance = monaco.editor.create(host, {
      ...BASE_EDITOR_OPTIONS,
      ...editorOptions(useSettings.getState().editor),
      model: null,
      theme: MONACO_THEME,
    });
    editorRef.current = instance;
    gutterRef.current = new GitGutter(instance);

    const reportCursor = () => {
      if (!focusedRef.current) return;
      const selection = instance.getSelection();
      const model = instance.getModel();
      if (!selection || !model) return;
      useEditor.getState().setCursor({
        line: selection.positionLineNumber,
        column: selection.positionColumn,
        selected: model.getValueInRange(selection).length,
      });
    };

    const disposables = [
      instance.onDidChangeCursorSelection(reportCursor),
      instance.onDidFocusEditorText(() => {
        lastFocused = instance;
        useEditor.getState().focusGroup(groupId);
        focusedRef.current = true;
        reportCursor();
      }),
      instance.onDidBlurEditorText(() => saveAllOnBlur(project)),
      instance.addAction({
        id: "ce-ade.addSelectionToAgent",
        label: "Add Selection to Agent",
        contextMenuGroupId: "navigation",
        contextMenuOrder: 0,
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL],
        run: (current) => {
          const model = current.getModel();
          const selection = current.getSelection();
          if (!model) return;
          const empty = !selection || selection.isEmpty();
          attachToAgent({
            path: tabRef.current.path,
            startLine: empty ? null : selection.startLineNumber,
            endLine: empty ? null : selection.endLineNumber,
            text: empty ? null : model.getValueInRange(selection),
            language: model.getLanguageId(),
          });
        },
      }),
    ];

    return () => {
      const current = tabRef.current;
      const state = instance.saveViewState();
      if (state) viewStates.set(current.id, state);
      for (const disposable of disposables) disposable.dispose();
      gutterRef.current?.dispose();
      gutterRef.current = null;
      instance.setModel(null);
      instance.dispose();
      editorRef.current = null;
    };
  }, [groupId, project]);

  useEffect(() => {
    editorRef.current?.updateOptions(editorOptions(settings));
  }, [settings]);

  useEffect(() => {
    const instance = editorRef.current;
    if (!instance) return;
    let cancelled = false;
    setModelPath(null);
    void loadDocument(project, tab.path).then((model) => {
      if (cancelled || !editorRef.current) return;
      instance.setModel(model);
      if (model) {
        const state = viewStates.get(tab.id);
        if (state) instance.restoreViewState(state);
        if (focusedRef.current) instance.focus();
      }
      setModelPath(model ? tab.path : null);
    });
    return () => {
      cancelled = true;
      if (instance.getModel()) {
        const state = instance.saveViewState();
        if (state) viewStates.set(tab.id, state);
      }
    };
  }, [project, tab.id, tab.path]);

  useEffect(() => {
    if (focused && modelPath) editorRef.current?.focus();
  }, [focused, modelPath]);

  useEffect(() => {
    if (modelPath) useAgents.getState().clearChanged(modelPath);
  }, [modelPath]);

  useEffect(() => {
    const gutter = gutterRef.current;
    if (!gutter || !modelPath) return;
    const location = repoForPath(repos, project, modelPath);
    if (!location) {
      gutter.setBase(null);
      return;
    }
    let cancelled = false;
    void headFile(location.repo, location.path, null)
      .then((head) => {
        if (!cancelled) gutter.setBase(head.missing || head.binary || head.truncated ? null : head.text);
      })
      .catch(() => {
        if (!cancelled) gutter.setBase(null);
      });
    return () => {
      cancelled = true;
    };
  }, [modelPath, project, repos, gitToken]);

  useEffect(() => {
    const instance = editorRef.current;
    if (!reveal || reveal.tabId !== tab.id || modelPath !== tab.path || !instance) return;
    const model = instance.getModel();
    if (!model) return;
    const line = Math.min(Math.max(1, reveal.line), model.getLineCount());
    const column = Math.max(1, reveal.column);
    const range = new monaco.Range(line, column, line, reveal.endColumn ?? column);
    instance.setSelection(range);
    instance.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Smooth);
    instance.focus();
    useEditor.getState().consumeReveal(reveal.nonce);
  }, [reveal, tab.id, tab.path, modelPath]);

  return <div id={`code-editor-${groupId}`} ref={hostRef} className="min-h-0 min-w-0 flex-1" />;
}

/** The editor that last had focus, for commands such as "Go to Line" or "Format Document". */
export function focusedCodeEditor() {
  const editors = monaco.editor.getEditors();
  if (lastFocused && editors.includes(lastFocused)) return lastFocused;
  return editors.find((item) => item.hasTextFocus()) ?? editors[0] ?? null;
}
