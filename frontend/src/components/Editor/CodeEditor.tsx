import { useEffect, useRef, useState } from "react";
import type { editor } from "monaco-editor";
import { attachToAgent } from "../../lib/agent-context";
import { runWhenIdle } from "../../lib/input-gate";
import { GitGutter } from "../../lib/monaco/git-gutter";
import { watchEditorSize } from "../../lib/monaco/layout";
import { documentModel, loadDocument, saveAllOnBlur } from "../../lib/monaco/documents";
import { BASE_EDITOR_OPTIONS, editorOptions } from "../../lib/monaco/options";
import { monaco, setupMonaco } from "../../lib/monaco/setup";
import { MONACO_THEME } from "../../lib/monaco/theme";
import { readViewState, writeViewState } from "../../lib/monaco/view-state";
import { repoForPath } from "../../lib/paths";
import { useEditor, type FileTab } from "../../lib/stores/editor";
import { useSettings } from "../../lib/stores/settings";
import { useZoomLevel } from "../../lib/zoom";
import { domId } from "../../lib/tree";
import { headFile } from "../../lib/workbench-client";

let lastFocused: editor.ICodeEditor | null = null;

type Props = {
  project: string;
  groupId: string;
  tab: FileTab;
  focused: boolean;
  visible: boolean;
  repos: string[];
  /** Changes when commits or checkouts may have moved HEAD. */
  gitToken: string;
};

/** One Monaco editor per open file tab. Hidden tabs stay mounted so switching back is instant. */
export function CodeEditor({ project, groupId, tab, focused, visible, repos, gitToken }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const gutterRef = useRef<GitGutter | null>(null);
  const tabRef = useRef(tab);
  const focusedRef = useRef(focused);
  const visibleRef = useRef(visible);
  const [modelPath, setModelPath] = useState<string | null>(null);
  const suspendChrome = useRef(false);
  const settings = useSettings((state) => state.editor);
  const zoom = useZoomLevel();
  const reveal = useEditor((state) => (state.reveal?.tabId === tab.id ? state.reveal : null));
  tabRef.current = tab;
  focusedRef.current = focused;
  visibleRef.current = visible;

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

    let cursorTimer = 0;
    let selecting = false;
    let scrolling = false;
    let scrollTimer = 0;
    const chromeOptions = (quiet: boolean): editor.IEditorOptions => {
      if (quiet) {
        return {
          smoothScrolling: false,
          renderWhitespace: "none",
          stickyScroll: { enabled: false },
          guides: { bracketPairs: false, indentation: false, highlightActiveIndentation: false },
        };
      }
      const editorSettings = useSettings.getState().editor;
      return {
        smoothScrolling: editorSettings.smoothScrolling,
        renderWhitespace: editorSettings.renderWhitespace,
        stickyScroll: { enabled: editorSettings.stickyScroll, maxLineCount: 4 },
        guides: {
          bracketPairs: editorSettings.bracketPairs ? "active" : false,
          indentation: true,
          highlightActiveIndentation: false,
        },
      };
    };
    const setChrome = (quiet: boolean) => {
      suspendChrome.current = quiet;
      instance.updateOptions(chromeOptions(quiet));
    };
    const reportCursor = () => {
      if (selecting || !focusedRef.current || !visibleRef.current) return;
      window.clearTimeout(cursorTimer);
      cursorTimer = window.setTimeout(() => {
        cursorTimer = 0;
        if (selecting || !focusedRef.current || !visibleRef.current) return;
        const selection = instance.getSelection();
        const model = instance.getModel();
        if (!selection || !model) return;
        const start = model.getOffsetAt(selection.getStartPosition());
        const end = model.getOffsetAt(selection.getEndPosition());
        useEditor.getState().setCursor({
          line: selection.positionLineNumber,
          column: selection.positionColumn,
          selected: Math.abs(end - start),
        });
      }, 80);
    };
    let stopGesture: (() => void) | null = null;
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest(".view-lines, .margin")) return;
      const originX = event.clientX;
      const originY = event.clientY;
      const move = (moveEvent: PointerEvent) => {
        if (selecting) return;
        if (Math.abs(moveEvent.clientX - originX) + Math.abs(moveEvent.clientY - originY) < 3) return;
        selecting = true;
        window.clearTimeout(cursorTimer);
        window.clearTimeout(scrollTimer);
        scrolling = false;
        // Whitespace marks and indent guides measure every column on each move.
        // Smooth scrolling makes an edge-drag reveal trail the pointer.
        if (!suspendChrome.current) setChrome(true);
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        stopGesture = null;
        if (!selecting) return;
        selecting = false;
        setChrome(false);
        reportCursor();
      };
      stopGesture = up;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    };
    host.addEventListener("pointerdown", onPointerDown);

    const endScroll = () => {
      window.clearTimeout(scrollTimer);
      scrollTimer = 0;
      if (!scrolling || selecting) return;
      scrolling = false;
      setChrome(false);
    };
    const beginScroll = () => {
      if (selecting) return;
      window.clearTimeout(scrollTimer);
      if (!scrolling) {
        scrolling = true;
        setChrome(true);
      }
      scrollTimer = window.setTimeout(endScroll, 160);
    };
    const onWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest(".monaco-editor")) return;
      beginScroll();
    };
    const onScrollPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest(".scrollbar")) return;
      window.clearTimeout(scrollTimer);
      if (!selecting && !scrolling) {
        scrolling = true;
        setChrome(true);
      }
      const up = () => {
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        endScroll();
      };
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    };
    host.addEventListener("wheel", onWheel, { capture: true, passive: true });
    host.addEventListener("pointerdown", onScrollPointerDown, true);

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
      writeViewState(current.id, instance.saveViewState());
      window.clearTimeout(scrollTimer);
      window.clearTimeout(cursorTimer);
      stopGesture?.();
      suspendChrome.current = false;
      host.removeEventListener("wheel", onWheel, true);
      host.removeEventListener("pointerdown", onPointerDown);
      host.removeEventListener("pointerdown", onScrollPointerDown, true);
      for (const disposable of disposables) disposable.dispose();
      gutterRef.current?.dispose();
      gutterRef.current = null;
      instance.setModel(null);
      instance.dispose();
      editorRef.current = null;
    };
  }, [groupId, project, tab.id]);

  const optionStamp = `${settings.fontFamily}\0${settings.fontSize}\0${settings.lineHeight}\0${settings.tabSize}\0${settings.wordWrap}\0${settings.minimap}\0${settings.lineNumbers}\0${settings.renderWhitespace}\0${settings.stickyScroll}\0${settings.bracketPairs}\0${settings.cursorStyle}\0${settings.ligatures}\0${settings.insertSpaces}\0${settings.smoothScrolling}`;
  useEffect(() => {
    if (suspendChrome.current) return;
    editorRef.current?.updateOptions(editorOptions(settings, zoom));
  }, [settings, optionStamp, zoom]);

  useEffect(() => {
    const instance = editorRef.current;
    const host = hostRef.current;
    if (!instance || !host || !visible) return;
    return watchEditorSize(instance, host);
  }, [visible, tab.id]);

  useEffect(() => {
    const instance = editorRef.current;
    if (!instance) return;
    let cancelled = false;
    const apply = (model: editor.ITextModel | null) => {
      if (cancelled || editorRef.current !== instance) return;
      if (model && instance.getModel() === model) {
        setModelPath(tab.path);
        return;
      }
      instance.setModel(model);
      if (model) {
        const state = readViewState(tab.id);
        if (state) instance.restoreViewState(state);
        if (focusedRef.current && visibleRef.current) instance.focus();
      }
      setModelPath(model ? tab.path : null);
    };
    const cached = documentModel(project, tab.path);
    if (cached) apply(cached);
    else {
      void loadDocument(project, tab.path).then((model) => {
        if (!cancelled) apply(model);
      });
    }
    return () => {
      cancelled = true;
      if (instance.getModel()) writeViewState(tab.id, instance.saveViewState());
    };
  }, [project, tab.id, tab.path]);

  useEffect(() => {
    if (focused && visible && modelPath) editorRef.current?.focus();
  }, [focused, visible, modelPath]);

  useEffect(() => {
    if (!visible) return;
    const gutter = gutterRef.current;
    if (!gutter || !modelPath) return;
    const location = repoForPath(repos, project, modelPath);
    if (!location) {
      gutter.setBase(null);
      return;
    }
    let cancelled = false;
    const stop = runWhenIdle(() => {
      void headFile(location.repo, location.path, null)
        .then((head) => {
          if (!cancelled) gutter.setBase(head.missing || head.binary || head.truncated ? null : head.text);
        })
        .catch(() => {
          if (!cancelled) gutter.setBase(null);
        });
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [visible, modelPath, project, repos, gitToken]);

  useEffect(() => {
    const instance = editorRef.current;
    if (!reveal || reveal.tabId !== tab.id || modelPath !== tab.path || !instance) return;
    const model = instance.getModel();
    if (!model) return;
    const line = Math.min(Math.max(1, reveal.line), model.getLineCount());
    const column = Math.max(1, reveal.column);
    const range = new monaco.Range(line, column, line, reveal.endColumn ?? column);
    instance.setSelection(range);
    instance.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Immediate);
    if (visibleRef.current) instance.focus();
    useEditor.getState().consumeReveal(reveal.nonce);
  }, [reveal, tab.id, tab.path, modelPath]);

  return <div id={domId("code-editor", tab.id)} ref={hostRef} className="min-h-0 min-w-0 flex-1" />;
}

/** The editor that last had focus, for commands such as "Go to Line" or "Format Document". */
export function focusedCodeEditor() {
  const editors = monaco.editor.getEditors();
  if (lastFocused && editors.includes(lastFocused)) return lastFocused;
  return editors.find((item) => item.hasTextFocus()) ?? editors[0] ?? null;
}
