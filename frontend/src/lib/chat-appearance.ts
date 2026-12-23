import { useLayoutEffect, type RefObject } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { EditorSettings } from "../../../types/git";
import { useSettings } from "./stores/settings";
import { readProjectsMetrics, type ProjectsMetrics } from "./projects-metrics";
import { scaledPx, useZoomLevel } from "./zoom";
import { editorOptions } from "./monaco/options";
import type { monaco } from "./monaco/setup";

export function editorAppearance(editor: EditorSettings) {
  const { fontFamily, fontSize, lineHeight, ligatures, wordWrap, minimap, lineNumbers,
    renderWhitespace, stickyScroll, bracketPairs, cursorStyle } = editor;
  return { fontFamily, fontSize, lineHeight, ligatures, wordWrap, minimap, lineNumbers,
    renderWhitespace, stickyScroll, bracketPairs, cursorStyle };
}

type Custom = { editor: ReturnType<typeof editorAppearance>; tree: ProjectsMetrics };

type AppearanceState = { sync: boolean; custom?: Custom };
export const useChatAppearance = create<AppearanceState>()(
  persist<AppearanceState>(() => ({ sync: true }), { name: "ce-ade.chat-mode-appearance" }),
);

export function mainAppearance(): Custom {
  return { editor: editorAppearance(useSettings.getState().editor), tree: readProjectsMetrics() };
}

export function useChatTreeStyle() {
  const tree = useChatAppearance(s => s.sync ? undefined : s.custom?.tree);
  const zoom = useZoomLevel();
  return {
    fontSize: tree ? scaledPx(tree.textSize, zoom) : "var(--projects-text-size)",
    paddingInline: tree ? scaledPx(tree.padding, zoom) : "var(--projects-padding)",
    "--chat-row-height": tree ? scaledPx(tree.rowHeight, zoom) : "var(--projects-row-height)",
  };
}

// Update in place so changing styles keeps the current model, selection and undo history.
export function useChatEditorAppearance(ref: RefObject<monaco.editor.IStandaloneCodeEditor | null>, path: string, disableInline = false) {
  const editor = useSettings(s => s.editor);
  const custom = useChatAppearance(s => s.sync ? undefined : s.custom?.editor);
  const zoom = useZoomLevel();
  useLayoutEffect(() => {
    const options = editorOptions({ ...editor, ...custom }, zoom, path);
    if (disableInline) options.inlineSuggest = { enabled: false };
    ref.current?.updateOptions(options);
  }, [ref, editor, custom, zoom, path, disableInline]);
}
