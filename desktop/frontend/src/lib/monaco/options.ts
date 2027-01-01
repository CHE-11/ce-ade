import type { editor } from "monaco-editor";
import type { EditorSettings } from "../../../../types/git";
import { readZoom, scaleByZoom } from "../zoom";
import { wrapsFile } from "../word-wrap";
import { tagRenameEnabled } from "./tag-pairs";

/** The bundled variable font comes first, so the editor looks the same on every computer. */
export const BUNDLED_EDITOR_FONT = "JetBrains Mono Variable";
export const DEFAULT_EDITOR_FONT = `'${BUNDLED_EDITOR_FONT}', 'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, 'SF Mono', Menlo, monospace`;
/** Monaco reads a line height under 8 as a multiple of the font size. */
const DEFAULT_LINE_HEIGHT = 1.6;

export function editorOptions(settings: EditorSettings, zoom = readZoom(), path?: string): editor.IEditorOptions & editor.IGlobalEditorOptions {
  const custom = settings.fontFamily.trim();
  const fontSize = scaleByZoom(settings.fontSize, zoom);
  const suggestBase = Math.max(10, Math.min(12, Math.round(settings.fontSize * 0.85)));
  const suggestFontSize = scaleByZoom(suggestBase, zoom);
  const suggestLineHeight = scaleByZoom(Math.round(suggestBase * 1.65), zoom);
  // Values under 8 are multiples of the font size, so they already follow the scaled font.
  const lineHeight = settings.lineHeight >= 8 ? scaleByZoom(settings.lineHeight, zoom) : settings.lineHeight > 0 ? settings.lineHeight : DEFAULT_LINE_HEIGHT;
  return {
    linkedEditing: tagRenameEnabled(settings),
    fontFamily: custom || DEFAULT_EDITOR_FONT,
    inlineSuggest: { enabled: true, showToolbar: "onHover", suppressSuggestions: false },
    // The variable font reads thin on dark backgrounds at 400.
    fontWeight: custom ? "normal" : "450",
    fontSize,
    suggestFontSize,
    suggestLineHeight,
    lineHeight,
    letterSpacing: custom ? 0 : scaleByZoom(0.2, zoom),
    padding: { top: scaleByZoom(14, zoom), bottom: scaleByZoom(14, zoom) },
    cursorWidth: scaleByZoom(2, zoom),
    lineDecorationsWidth: scaleByZoom(14, zoom),
    scrollbar: {
      verticalScrollbarSize: scaleByZoom(8, zoom),
      horizontalScrollbarSize: scaleByZoom(8, zoom),
      verticalSliderSize: scaleByZoom(6, zoom),
      horizontalSliderSize: scaleByZoom(6, zoom),
      useShadows: false,
    },
    fontLigatures: settings.ligatures,
    fontVariations: !custom,
    tabSize: settings.tabSize,
    insertSpaces: settings.insertSpaces,
    detectIndentation: true,
    wordWrap: (path ? wrapsFile(settings, path) : settings.wordWrap) ? "on" : "off",
    wrappingStrategy: "advanced",
    minimap: { enabled: settings.minimap, renderCharacters: false, scale: 1, showSlider: "mouseover" },
    lineNumbers: settings.lineNumbers,
    renderWhitespace: settings.renderWhitespace,
    stickyScroll: { enabled: settings.stickyScroll, maxLineCount: 4 },
    bracketPairColorization: { enabled: settings.bracketPairs, independentColorPoolPerBracketType: false },
    guides: { bracketPairs: settings.bracketPairs ? "active" : false, indentation: true, highlightActiveIndentation: false },
    cursorStyle: settings.cursorStyle,
    cursorBlinking: "solid",
    // Wheel ticks jump immediately. Animating them waits for the next frame and eases for 125ms.
    smoothScrolling: false,
    cursorSmoothCaretAnimation: "off",
    matchBrackets: "never",
    occurrencesHighlight: "off",
    renderLineHighlight: "line",
    dragAndDrop: false,
    codeLens: false,
  };
}

/** Options that never change with settings. */
export const BASE_EDITOR_OPTIONS: editor.IStandaloneEditorConstructionOptions = {
  automaticLayout: false,
  scrollBeyondLastLine: false,
  padding: { top: 14, bottom: 14 },
  renderLineHighlight: "line",
  renderLineHighlightOnlyWhenFocus: true,
  roundedSelection: false,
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
  occurrencesHighlight: "off",
  selectionHighlight: false,
  matchBrackets: "never",
  dragAndDrop: false,
  codeLens: false,
  "semanticHighlighting.enabled": true,
  suggest: { preview: true, showStatusBar: true, insertMode: "replace" },
  hover: { enabled: "on", delay: 250, sticky: true, above: true },
  lightbulb: { enabled: "onCode" as editor.ShowLightbulbIconMode },
  inlayHints: { enabled: "offUnlessPressed" },
};
