import { profiling, sample } from "../../lib/performance/profiler";
import { useViewMetrics } from "../../lib/performance/resource-tracker";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { editor } from "monaco-editor";
import { attachToAgent } from "../../lib/agent-context";
import { copyDraft } from "../../lib/composer-transfer";
import { runWhenIdle } from "../../lib/input-gate";
import { GitGutter } from "../../lib/monaco/git-gutter";
import { SUPPORTED_IMPORT_LANGUAGES } from "../../lib/import-edits";
import { hasReadyLspCodeActions } from "../../lib/lsp/manager";
import { fixAllPaths, missingPath, missingSymbol, touchesImport } from "../../lib/monaco/import-actions";
import { installEndpointer } from "../../lib/Endpointer";
import { installAutoCloseTag, installMultiTagRename } from "../../lib/monaco/tag-renaming";
import { jsxCommentEdits } from "../../lib/monaco/jsx-comments";
import { watchEditorSize } from "../../lib/monaco/layout";
import { installMarkdownEditorDrop } from "../../lib/markdown-drop";
import { attachCompletions } from "../../lib/monaco/inline-completion";
import { documentModel, loadDocument, saveAllOnBlur } from "../../lib/monaco/documents";
import { BASE_EDITOR_OPTIONS, editorOptions } from "../../lib/monaco/options";
import { monaco, setupMonaco } from "../../lib/monaco/setup";
import { MONACO_THEME } from "../../lib/monaco/theme";
import { readViewState, writeViewState } from "../../lib/monaco/view-state";
import { repoForPath } from "../../lib/paths";
import { useEditor, type FileTab } from "../../lib/stores/editor";
import { useSettings } from "../../lib/stores/settings";
import { showToast } from "../../lib/stores/toasts";
import { useZoomLevel } from "../../lib/zoom";
import { domId, messageOf } from "../../lib/tree";
import { headFile } from "../../lib/workbench-client";

let lastFocused: editor.ICodeEditor | null = null;

const HEAD_CACHE_LIMIT = 100;
const HEAD_TEXT_BYTES = 8 * 1024 * 1024;
let headBytes = 0;
const headCache = new Map<string, string | null>();

function readHeadCache(key: string) {
  if (!headCache.has(key)) return undefined;
  const value = headCache.get(key)!;
  headCache.delete(key);
  headCache.set(key, value);
  return value;
}

function writeHeadCache(key: string, value: string | null) {
  headBytes -= (headCache.get(key)?.length ?? 0) * 2;
  headCache.delete(key);
  const bytes = (value?.length ?? 0) * 2;
  if (bytes > HEAD_TEXT_BYTES) return;
  headCache.set(key, value);
  headBytes += bytes;
  while (headCache.size > HEAD_CACHE_LIMIT || headBytes > HEAD_TEXT_BYTES) {
    const oldest = headCache.keys().next().value!;
    headBytes -= (headCache.get(oldest)?.length ?? 0) * 2;
    headCache.delete(oldest);
  }
}

type Props = {
  project: string;
  groupId: string;
  tab: FileTab | null;
  ready: boolean;
  focused: boolean;
  visible: boolean;
  readingPosition?: React.RefObject<{ path: string; line: number }>;
  repos: string[];
  /** Changes when commits or checkouts may have moved HEAD. */
  gitToken: string;
};

/** One persistent Monaco editor per editor group. Switching file tabs swaps models in place for instant transitions. */
export function CodeEditor({ project, groupId, tab, ready, focused, visible, readingPosition, repos, gitToken }: Props) {
  useViewMetrics("code", visible && ready);
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const gutterRef = useRef<GitGutter | null>(null);
  const projectRef = useRef(project);
  const tabRef = useRef(tab);
  const focusedRef = useRef(focused);
  const visibleRef = useRef(visible);
  const attachedRef = useRef<{ project: string; tabId: string } | null>(null);
  const [modelPath, setModelPath] = useState<string | null>(null);
  const suspendChrome = useRef(false);
  const settings = useSettings((state) => state.editor);
  const zoom = useZoomLevel();
  const reveal = useEditor((state) => (tab && state.reveal?.tabId === tab.id ? state.reveal : null));
  projectRef.current = project;
  tabRef.current = tab;
  focusedRef.current = focused;
  visibleRef.current = visible;

  useLayoutEffect(() => {
    setupMonaco();
    const host = hostRef.current;
    if (!host) return;
    const instance = monaco.editor.create(host, {
      ...BASE_EDITOR_OPTIONS,
      ...editorOptions(useSettings.getState().editor, undefined, tab?.path),
      selectionHighlight: true,
      gotoLocation: { multipleDefinitions: "goto", alternativeDefinitionCommand: "" },
      model: null,
      theme: MONACO_THEME,
    });
    editorRef.current = instance;
    gutterRef.current = new GitGutter(instance);

    let cursorTimer = 0;
    let selecting = false;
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
        smoothScrolling: false,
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

    const missingHere = instance.createContextKey<boolean>("ceMissingImport", false);
    const multiple = instance.createContextKey<boolean>("ceMultipleMissingImports", false);
    let missing: editor.IMarker[] = [];
    const updateImportAtCursor = () => {
      const selection = instance.getSelection();
      const model = instance.getModel();
      missingHere.set(!!model && !!selection && missing.some(marker => touchesImport(model, marker, selection)));
    };
    const updateImports = () => {
      const model = instance.getModel();
      const names = new Set<string>();
      const paths = new Set<string>();
      missing = [];
      if (model && (SUPPORTED_IMPORT_LANGUAGES as readonly string[]).includes(model.getLanguageId())) {
        for (const marker of monaco.editor.getModelMarkers({ resource: model.uri })) {
          const path = missingPath(model, marker);
          const sym = path ? null : missingSymbol(model, marker);
          if (path) paths.add(path);
          else if (sym) names.add(sym);
          else continue;
          missing.push(marker);
        }
      }
      updateImportAtCursor();
      multiple.set(paths.size + names.size > 1);
    };
    const selectionContext = (current: editor.ICodeEditor) => {
      const model = current.getModel();
      const selections = current.getSelections();
      const activeTab = tabRef.current;
      const project = projectRef.current;
      if (!model || !selections?.length || !activeTab || !project || attachedRef.current?.project !== project || attachedRef.current.tabId !== activeTab.id) return;
      const markers = monaco.editor.getModelMarkers({ resource: model.uri });
      const contexts = selections.map((selection) => {
        const { startLineNumber, endLineNumber, endColumn } = selection;
        const endLine = endColumn === 1 && endLineNumber > startLineNumber ? endLineNumber - 1 : endLineNumber;
        const range = selection.isEmpty()
          ? new monaco.Range(startLineNumber, 1, startLineNumber, model.getLineMaxColumn(startLineNumber))
          : selection;
        const diagnostics = markers
          .filter((marker) => marker.startLineNumber <= endLine && marker.endLineNumber >= startLineNumber)
          .map((marker) => {
            const code = typeof marker.code === "object" ? marker.code.value : marker.code;
            const label = [monaco.MarkerSeverity[marker.severity], marker.source, code].filter(Boolean).join(" ");
            return `${marker.startLineNumber}:${marker.startColumn} ${label}: ${marker.message}`;
          });
        return {
          path: activeTab.path,
          startLine: startLineNumber,
          endLine,
          text: model.getValueInRange(range),
          language: model.getLanguageId(),
          diagnostics: [...new Set(diagnostics)],
        };
      });
      return { project, contexts };
    };
    const disposables = [
      installEndpointer(instance),
      installAutoCloseTag(instance),
      installMultiTagRename(instance),
      instance.addAction({
        id: "ce-ade.toggleJsxComment",
        label: "Toggle JSX Line Comment",
        precondition: "!editorReadonly && (editorLangId == typescript || editorLangId == javascript)",
        keybindingContext: "editorTextFocus",
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Slash],
        run: current => {
          const model = current.getModel();
          const selections = current.getSelections();
          if (!model || !selections?.length) return;
          const edits = /\.[jt]sx$/i.test(model.uri.path) && jsxCommentEdits(model.getValue(), model.uri.path,
            selections.map(s => ({
              from: model.getOffsetAt(s.getStartPosition()),
              to: model.getOffsetAt(s.getEndPosition()),
            })));
          if (!edits) return current.trigger("ce-ade", "editor.action.commentLine", null);
          if (!edits.length) return;
          current.pushUndoStop();
          current.executeEdits("ce-ade.toggleJsxComment", edits.map(({ from, to, text }) => ({
            range: monaco.Range.fromPositions(model.getPositionAt(from), model.getPositionAt(to)), text,
          })));
          current.pushUndoStop();
        },
      }),
      instance.onDidChangeModel(updateImports),
      instance.onDidChangeCursorSelection(updateImportAtCursor),
      monaco.editor.onDidChangeMarkers(resources => {
        if (resources.some(uri => uri.toString() === instance.getModel()?.uri.toString())) updateImports();
      }),
      instance.addAction({
        id: "ce-ade.addImport",
        label: "Add Import",
        precondition: "ceMissingImport && !editorReadonly",
        contextMenuGroupId: "navigation",
        contextMenuOrder: 1,
        run: current => current.trigger("ce-ade", "editor.action.codeAction", { kind: "quickfix", apply: "never" }),
      }),
      instance.addAction({
        id: "ce-ade.addMissingImports",
        label: "Add All Missing Imports",
        precondition: "ceMultipleMissingImports && !editorReadonly",
        contextMenuGroupId: "navigation",
        contextMenuOrder: 2,
        run: current => {
          const model = current.getModel();
          const hasBrokenPath = model && missing.some(marker => Boolean(missingPath(model, marker)));
          const isTs = model && ["typescript", "javascript"].includes(model.getLanguageId());
          const lspReady = model ? hasReadyLspCodeActions(model) : false;
          const kind = !hasBrokenPath && isTs && lspReady ? "source.addMissingImports.ts" : fixAllPaths;
          current.trigger("ce-ade", "editor.action.codeAction", { kind, apply: "ifSingle" });
        },
      }),
      instance.onDidChangeCursorSelection(reportCursor),
      instance.onDidFocusEditorText(() => {
        lastFocused = instance;
        useEditor.getState().focusGroup(groupId);
        focusedRef.current = true;
        reportCursor();
      }),
      instance.onDidBlurEditorText(() => {
        if (projectRef.current) saveAllOnBlur(projectRef.current);
      }),
      instance.addAction({
        id: "ce-ade.addToChat",
        label: "Add to Chat",
        contextMenuGroupId: "navigation",
        contextMenuOrder: 0,
        run: (current) => {
          const selected = selectionContext(current);
          if (selected) attachToAgent(selected.contexts, selected.project);
        },
      }),
      instance.addAction({
        id: "ce-ade.copySelectReference",
        label: "Copy Select Reference",
        precondition: "editorHasSelection",
        contextMenuGroupId: "navigation",
        contextMenuOrder: 0.75,
        run: async (current) => {
          const selected = selectionContext(current);
          if (!selected) return;
          try {
            await copyDraft(selected.project, {
              text: "",
              context: selected.contexts.map(item => ({ ...item, id: crypto.randomUUID() })),
              media: [],
            });
            showToast({ tone: "success", message: "Copied code reference", duration: 2500 });
          } catch (error) {
            showToast({ tone: "error", title: "Could not copy code reference", message: messageOf(error) });
          }
        },
      }),
      instance.addAction({
        id: "ce-ade.addSelectionToAgent",
        label: "Add Selection to Current Chat",
        contextMenuGroupId: "navigation",
        contextMenuOrder: 0.5,
        run: (current) => {
          const model = current.getModel();
          const selection = current.getSelection();
          const activeTab = tabRef.current;
          if (!model || !activeTab) return;
          const empty = !selection || selection.isEmpty();
          attachToAgent({
            path: activeTab.path,
            startLine: empty ? null : selection.startLineNumber,
            endLine: empty ? null : selection.endLineNumber,
            text: empty ? null : model.getValueInRange(selection),
            language: model.getLanguageId(),
          });
        },
      }),
    ];

    return () => {
      const model = instance.getModel();
      if (model && !model.isDisposed() && attachedRef.current) {
        writeViewState(attachedRef.current.project, attachedRef.current.tabId, instance.saveViewState());
      }
      attachedRef.current = null;
      window.clearTimeout(cursorTimer);
      stopGesture?.();
      suspendChrome.current = false;
      host.removeEventListener("pointerdown", onPointerDown);
      for (const disposable of disposables) disposable.dispose();
      gutterRef.current?.dispose();
      gutterRef.current = null;
      instance.setModel(null);
      instance.dispose();
      editorRef.current = null;
      if (lastFocused === instance) lastFocused = null;
    };
  }, [groupId]);

  const optionStamp = `${settings.fontFamily}\0${settings.fontSize}\0${settings.lineHeight}\0${settings.tabSize}\0${settings.wordWrap}\0${settings.minimap}\0${settings.lineNumbers}\0${settings.renderWhitespace}\0${settings.stickyScroll}\0${settings.bracketPairs}\0${settings.cursorStyle}\0${settings.ligatures}\0${settings.insertSpaces}\0${settings.smoothScrolling}`;
  useEffect(() => {
    if (suspendChrome.current) return;
    editorRef.current?.updateOptions(editorOptions(settings, zoom, tab?.path));
  }, [settings, optionStamp, zoom, tab?.path]);

  useLayoutEffect(() => {
    const instance = editorRef.current;
    const host = hostRef.current;
    if (!instance || !host || !visible) return;
    // watchEditorSize performs the initial layout synchronously.
    return watchEditorSize(instance, host);
  }, [visible, groupId]);

  useLayoutEffect(() => {
    const instance = editorRef.current;
    if (!instance) return;
    const prevModel = instance.getModel();
    if (prevModel && !prevModel.isDisposed() && attachedRef.current) {
      writeViewState(attachedRef.current.project, attachedRef.current.tabId, instance.saveViewState());
    }
    attachedRef.current = null;

    if (!tab || !ready || !project) {
      if (prevModel) instance.setModel(null);
      gutterRef.current?.setBase(null);
      setModelPath(null);
      return;
    }

    let cancelled = false;
    const apply = (model: editor.ITextModel | null) => {
      if (cancelled || editorRef.current !== instance) return;
      if (model && model.isDisposed()) return;
      if (model && instance.getModel() === model) {
        attachedRef.current = { project, tabId: tab.id };
        setModelPath(tab.path);
        return;
      }
      const start = profiling ? performance.now() : 0;
      instance.setModel(model);
      if (model) {
        attachedRef.current = { project, tabId: tab.id };
        const state = readViewState(project, tab.id);
        if (state) instance.restoreViewState(state);
        if (focusedRef.current && visibleRef.current && !document.activeElement?.matches("[data-explorer-tree]")) instance.focus();
      }
      if (profiling) sample("monaco.attach", start);
      setModelPath(model ? tab.path : null);
    };

    const cached = documentModel(project, tab.path);
    if (cached && !cached.isDisposed()) {
      apply(cached);
      void loadDocument(project, tab.path);
    } else {
      if (prevModel) instance.setModel(null);
      gutterRef.current?.setBase(null);
      setModelPath(null);
      void loadDocument(project, tab.path).then((model) => {
        if (!cancelled) apply(model);
      });
    }

    return () => {
      cancelled = true;
      if (editorRef.current !== instance) return;
      const currentModel = instance.getModel();
      if (currentModel && !currentModel.isDisposed() && attachedRef.current) {
        writeViewState(attachedRef.current.project, attachedRef.current.tabId, instance.saveViewState());
      }
    };
  }, [groupId, project, tab?.id, tab?.path, ready]);

  useLayoutEffect(() => {
    const instance = editorRef.current;
    if (!instance || !visible || !ready || !tab || tab.path !== modelPath ||
        instance.getModel() !== documentModel(project, tab.path)) return;
    return installMarkdownEditorDrop(instance, project, tab.path);
  }, [groupId, project, tab?.id, tab?.path, modelPath, ready, visible]);

  const wasHidden = useRef(false);
  useLayoutEffect(() => {
    const instance = editorRef.current;
    if (!instance || !readingPosition || !tab) return;
    const path = project + "\0" + tab.path;
    if (!visible) {
      wasHidden.current = true;
      return;
    }
    if (wasHidden.current && readingPosition.current.path === path) {
      instance.revealLineNearTop(readingPosition.current.line, monaco.editor.ScrollType.Immediate);
    }
    wasHidden.current = false;
    const remember = () => {
      const line = instance.getVisibleRanges()[0]?.startLineNumber;
      if (visibleRef.current && line) readingPosition.current = { path, line };
    };
    remember();
    const subscription = instance.onDidScrollChange(remember);
    return () => subscription.dispose();
  }, [visible, project, tab?.path, ready, readingPosition]);

  useLayoutEffect(() => {
    const instance = editorRef.current;
    if (!instance || !visible || !focused || !ready || !tab || tab.path !== modelPath ||
        instance.getModel() !== documentModel(project, tab.path)) return;
    return attachCompletions(instance, project, settings);
  }, [groupId, project, tab?.id, tab?.path, modelPath, visible, focused, ready,
    settings.completionModel, settings.completionDelay, settings.completionTokens, settings.completionMultiline,
    settings.completionAlwaysIgnore, settings.completionEnabled]);

  useEffect(() => {
    if (focused && visible && modelPath && !document.activeElement?.matches("[data-explorer-tree]")) editorRef.current?.focus();
  }, [focused, visible, modelPath]);

  useEffect(() => {
    const gutter = gutterRef.current;
    if (!visible) return;
    if (!gutter || !modelPath || !project) {
      gutter?.setBase(null);
      return;
    }
    const location = repoForPath(repos, project, modelPath);
    if (!location) {
      gutter.setBase(null);
      return;
    }
    const cacheKey = `${location.repo}\0${location.path}\0${gitToken}`;
    const cached = readHeadCache(cacheKey);
    if (cached !== undefined) {
      gutter.setBase(cached);
      return;
    }
    gutter.setBase(null);
    let cancelled = false;
    const stop = runWhenIdle(() => {
      void headFile(location.repo, location.path, null)
        .then((head) => {
          const base = head.missing || head.binary || head.truncated ? null : head.text;
          writeHeadCache(cacheKey, base);
          if (!cancelled) gutter.setBase(base);
        })
        .catch(() => {
          writeHeadCache(cacheKey, null);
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
    if (!reveal || !tab || reveal.tabId !== tab.id || modelPath !== tab.path || !instance) return;
    const model = instance.getModel();
    if (!model) return;
    const line = Math.min(Math.max(1, reveal.line), model.getLineCount());
    const column = Math.max(1, reveal.column);
    const range = new monaco.Range(line, column, line, reveal.endColumn ?? column);
    instance.setSelection(range);
    instance.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Immediate);
    if (visibleRef.current) instance.focus();
    useEditor.getState().consumeReveal(reveal.nonce);
  }, [reveal, tab?.id, tab?.path, modelPath]);

  return <div id={domId("code-editor", groupId)} ref={hostRef} className="min-h-0 min-w-0 flex-1" />;
}

/** The editor that last had focus, for commands such as "Go to Line" or "Format Document". */
export function focusedCodeEditor() {
  const editors = monaco.editor.getEditors();
  const activeFocused = editors.find((item) => item.hasTextFocus() && item.getModel());
  if (activeFocused) return activeFocused;
  if (lastFocused && editors.includes(lastFocused) && lastFocused.getModel() && lastFocused.getDomNode()?.offsetParent !== null) {
    return lastFocused;
  }
  return (
    editors.find((item) => item.getModel() && item.getDomNode()?.offsetParent !== null) ??
    editors.find((item) => item.getModel()) ??
    null
  );
}
