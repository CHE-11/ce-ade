import type { editor } from "monaco-editor";
import type { EditorSettings } from "../../../../types/git";

/** The bundled variable font comes first, so the editor looks the same on every computer. */
export const BUNDLED_EDITOR_FONT = "JetBrains Mono Variable";
export const DEFAULT_EDITOR_FONT = `'${BUNDLED_EDITOR_FONT}', 'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, 'SF Mono', Menlo, monospace`;
/** Monaco reads a line height under 8 as a multiple of the font size. */
const DEFAULT_LINE_HEIGHT = 1.6;

export function editorOptions(settings: EditorSettings): editor.IEditorOptions & editor.IGlobalEditorOptions {
  const custom = settings.fontFamily.trim();
  return {
    fontFamily: custom || DEFAULT_EDITOR_FONT,
    // The variable font reads thin on dark backgrounds at 400.
    fontWeight: custom ? "normal" : "450",
    fontSize: settings.fontSize,
    lineHeight: settings.lineHeight > 0 ? settings.lineHeight : DEFAULT_LINE_HEIGHT,
    letterSpacing: custom ? 0 : 0.2,
    fontLigatures: settings.ligatures,
    fontVariations: !custom,
    tabSize: settings.tabSize,
    insertSpaces: settings.insertSpaces,
    detectIndentation: true,
    wordWrap: settings.wordWrap ? "on" : "off",
    minimap: { enabled: settings.minimap, renderCharacters: false, scale: 1, showSlider: "mouseover" },
    lineNumbers: settings.lineNumbers,
    renderWhitespace: settings.renderWhitespace,
    stickyScroll: { enabled: settings.stickyScroll, maxLineCount: 4 },
    bracketPairColorization: { enabled: settings.bracketPairs, independentColorPoolPerBracketType: false },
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
  padding: { top: 14, bottom: 14 },
  renderLineHighlight: "all",
  renderLineHighlightOnlyWhenFocus: true,
  roundedSelection: true,
  fixedOverflowWidgets: true,
  contextmenu: true,
  mouseWheelZoom: false,
  cursorWidth: 2,
  scrollbar: {
    verticalScrollbarSize: 8,
    horizontalScrollbarSize: 8,
    verticalSliderSize: 6,
    horizontalSliderSize: 6,
    useShadows: false,
  },
  overviewRulerBorder: false,
  overviewRulerLanes: 2,
  hideCursorInOverviewRuler: true,
  folding: true,
  showFoldingControls: "mouseover",
  glyphMargin: false,
  lineNumbersMinChars: 3,
  lineDecorationsWidth: 14,
  links: true,
  colorDecorators: true,
  occurrencesHighlight: "singleFile",
  "semanticHighlighting.enabled": true,
  suggest: { preview: true, showStatusBar: true, insertMode: "replace" },
  hover: { delay: 350, sticky: true },
  inlayHints: { enabled: "offUnlessPressed" },
};
