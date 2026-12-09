import type { editor } from "monaco-editor";
import type { EditorSettings } from "../../../../types/git";

export const DEFAULT_EDITOR_FONT = "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, 'SF Mono', Menlo, monospace";

export function editorOptions(settings: EditorSettings): editor.IEditorOptions & editor.IGlobalEditorOptions {
  return {
    fontFamily: settings.fontFamily.trim() || DEFAULT_EDITOR_FONT,
    fontSize: settings.fontSize,
    lineHeight: settings.lineHeight > 0 ? settings.lineHeight : 0,
    fontLigatures: settings.ligatures,
    tabSize: settings.tabSize,
    insertSpaces: settings.insertSpaces,
    detectIndentation: true,
    wordWrap: settings.wordWrap ? "on" : "off",
    minimap: { enabled: settings.minimap, renderCharacters: false, scale: 1 },
    lineNumbers: settings.lineNumbers,
    renderWhitespace: settings.renderWhitespace,
    stickyScroll: { enabled: settings.stickyScroll },
    bracketPairColorization: { enabled: settings.bracketPairs },
    guides: { bracketPairs: settings.bracketPairs ? "active" : false, indentation: true, highlightActiveIndentation: true },
    cursorStyle: settings.cursorStyle,
    cursorBlinking: "smooth",
    smoothScrolling: settings.smoothScrolling,
    cursorSmoothCaretAnimation: settings.smoothScrolling ? "on" : "off",
  };
}

/** Options that never change with settings. */
export const BASE_EDITOR_OPTIONS: editor.IStandaloneEditorConstructionOptions = {
  automaticLayout: true,
  scrollBeyondLastLine: false,
  padding: { top: 8, bottom: 8 },
  renderLineHighlight: "all",
  roundedSelection: true,
  fixedOverflowWidgets: true,
  contextmenu: true,
  mouseWheelZoom: false,
  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
  overviewRulerBorder: false,
  hideCursorInOverviewRuler: true,
  folding: true,
  showFoldingControls: "mouseover",
  lineDecorationsWidth: 10,
  links: true,
  colorDecorators: true,
  occurrencesHighlight: "singleFile",
  suggest: { preview: true, showStatusBar: true },
  inlayHints: { enabled: "offUnlessPressed" },
};
