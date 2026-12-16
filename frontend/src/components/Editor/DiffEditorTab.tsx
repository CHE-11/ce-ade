import { useEffect, useRef, useState } from "react";
import type { editor } from "monaco-editor";
import { diffDocumentPath } from "../../lib/editor-actions";
import { loadDocument } from "../../lib/monaco/documents";
import { watchEditorSize } from "../../lib/monaco/layout";
import { BASE_EDITOR_OPTIONS, editorOptions } from "../../lib/monaco/options";
import { monaco, setupMonaco } from "../../lib/monaco/setup";
import { MONACO_THEME } from "../../lib/monaco/theme";
import { joinPath } from "../../lib/paths";
import { useEditor, type DiffTab } from "../../lib/stores/editor";
import { useSettings } from "../../lib/stores/settings";
import { useZoomLevel } from "../../lib/zoom";
import { messageOf } from "../../lib/tree";
import { headFile, readTextFile } from "../../lib/workbench-client";

let scratch = 0;

function scratchModel(text: string, path: string, side: string) {
  scratch += 1;
  const language = monaco.languages.getLanguages().find((item) => item.extensions?.some((ext) => path.toLowerCase().endsWith(ext)))?.id;
  return monaco.editor.createModel(text, language, monaco.Uri.from({ scheme: "ce-ade-diff", path: `/${side}/${scratch}/${path}` }));
}

type Props = {
  project: string;
  tab: DiffTab;
  sideBySide: boolean;
  /** Changes when the working tree or HEAD may have changed. */
  gitToken: string;
};

/** HEAD on the left, the working file on the right. The right side edits the real document when it is inside the project. */
export function DiffEditorTab({ project, tab, sideBySide, gitToken }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const diffRef = useRef<editor.IStandaloneDiffEditor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const settings = useSettings((state) => state.editor);
  const zoom = useZoomLevel();
  const reveal = useEditor((state) => state.reveal);

  useEffect(() => {
    setupMonaco();
    const host = hostRef.current;
    if (!host) return;
    const instance = monaco.editor.createDiffEditor(host, {
      ...BASE_EDITOR_OPTIONS,
      ...editorOptions(useSettings.getState().editor, undefined, tab.path),
      theme: MONACO_THEME,
      originalEditable: false,
      renderSideBySide: sideBySide,
      useInlineViewWhenSpaceIsLimited: true,
      ignoreTrimWhitespace: false,
      renderOverviewRuler: true,
      hideUnchangedRegions: { enabled: true, contextLineCount: 4, minimumLineCount: 6, revealLineCount: 20 },
    });
    diffRef.current = instance;
    const stopLayout = watchEditorSize(instance, host);
    return () => {
      stopLayout();
      const model = instance.getModel();
      instance.setModel(null);
      model?.original.dispose();
      if (model?.modified.uri.scheme === "ce-ade-diff") model.modified.dispose();
      instance.dispose();
      diffRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    diffRef.current?.updateOptions({ ...editorOptions(settings, zoom, tab.path), renderSideBySide: sideBySide });
  }, [settings, sideBySide, zoom, tab.path]);

  useEffect(() => {
    const instance = diffRef.current;
    if (!instance) return;
    let cancelled = false;
    const documentPath = diffDocumentPath(tab, project);
    const deleted = tab.status === "deleted";
    setError(null);
    void (async () => {
      try {
        const head = await headFile(tab.repo, tab.previousPath ?? tab.path, null).catch(() => null);
        let modified: editor.ITextModel | null = null;
        if (!deleted && documentPath !== null) {
          modified = await loadDocument(project, documentPath);
        }
        if (!modified && !deleted && documentPath === null) {
          const file = await readTextFile(tab.repo, tab.path);
          modified = scratchModel(file.binary || file.tooLarge ? "" : file.text, tab.path, "working");
        }
        let textless = false;
        if (!modified && !deleted) {
          const doc = documentPath ? useEditor.getState().docs[documentPath] : undefined;
          textless = doc?.status === "binary" || doc?.status === "image" || doc?.status === "pdf" || doc?.status === "tooLarge";
        }
        if (cancelled) return;
        const original = scratchModel(head && !head.missing && !head.binary ? head.text : "", tab.previousPath ?? tab.path, "head");
        const right = modified ?? scratchModel("", tab.path, "working");
        if (modified) monaco.editor.setModelLanguage(original, modified.getLanguageId());
        const previous = instance.getModel();
        instance.setModel({ original, modified: right });
        instance.getModifiedEditor().updateOptions({ readOnly: deleted || !modified });
        previous?.original.dispose();
        if (previous?.modified.uri.scheme === "ce-ade-diff" && previous.modified !== right) previous.modified.dispose();
        if (head?.binary) setNotice("The committed version is binary.");
        else if (head?.truncated) setNotice("The committed version is too large to show in full.");
        else if (textless) setNotice("This file cannot be compared as text.");
        else setNotice(null);
      } catch (caught) {
        if (!cancelled) setError(messageOf(caught));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [project, tab, gitToken]);

  useEffect(() => {
    const instance = diffRef.current;
    if (!reveal || reveal.tabId !== tab.id || !instance) return;
    const target = instance.getModifiedEditor();
    if (!target.getModel()) return;
    target.revealLineInCenter(reveal.line);
    target.setPosition({ lineNumber: reveal.line, column: reveal.column });
    target.focus();
    useEditor.getState().consumeReveal(reveal.nonce);
  }, [reveal, tab.id]);

  return (
    <div id="diff-editor-tab" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {error ? (
        <div id="diff-editor-error" className="border-b border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs text-red-300">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div id="diff-editor-notice" className="border-b border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-400">
          {notice}
        </div>
      ) : null}
      <div id="diff-editor-host" ref={hostRef} className="min-h-0 min-w-0 flex-1" title={joinPath(tab.repo, tab.path)} />
    </div>
  );
}
