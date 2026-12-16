import * as monaco from "monaco-editor";
import type { editor } from "monaco-editor";

export const MONACO_THEME = "ce-ade";

let canvas: CanvasRenderingContext2D | null = null;

/** Monaco only accepts hex colors, and the app palette is written in oklch. */
export function cssColor(variable: string, fallback = "#000000") {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  if (!raw) {
    return fallback;
  }
  canvas ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!canvas) {
    return fallback;
  }
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = "#000";
  canvas.fillStyle = raw;
  canvas.fillRect(0, 0, 1, 1);
  const [r, g, b] = canvas.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function alpha(hex: string, amount: number) {
  return `${hex}${Math.round(amount * 255)
    .toString(16)
    .padStart(2, "0")}`;
}

function strip(hex: string) {
  return hex.replace("#", "");
}

type Syntax = Record<
  | "comment"
  | "punctuation"
  | "keyword"
  | "control"
  | "function"
  | "type"
  | "string"
  | "number"
  | "constant"
  | "property"
  | "parameter"
  | "variable"
  | "tag"
  | "component"
  | "attribute"
  | "decorator"
  | "regexp"
  | "escape"
  | "namespace"
  | "macro",
  string
>;

function syntaxPalette(light: boolean): Syntax {
  const read = (name: keyof Syntax, dark: string, bright: string) => cssColor(`--app-syntax-${name}`, light ? bright : dark);
  return {
    comment: read("comment", "#71717a", "#71717a"),
    punctuation: read("punctuation", "#9a9cae", "#6b6d80"),
    keyword: read("keyword", "#c4b5fd", "#6d28d9"),
    control: read("control", "#f0a0d0", "#c0267a"),
    function: read("function", "#9db4ff", "#2f55d4"),
    type: read("type", "#7fdbd6", "#0f7f86"),
    string: read("string", "#6ee7b7", "#047857"),
    number: read("number", "#f6ad6b", "#b4530b"),
    constant: read("constant", "#f6ad6b", "#b4530b"),
    property: read("property", "#c2dcf0", "#2a5a8c"),
    parameter: read("parameter", "#f2cf9a", "#9a5b12"),
    variable: read("variable", "#e4e4e7", "#27272a"),
    tag: read("tag", "#f38b8b", "#c02a2a"),
    component: read("component", "#7fdbd6", "#0f7f86"),
    attribute: read("attribute", "#e8c77a", "#94650c"),
    decorator: read("decorator", "#ead27a", "#8a7a0c"),
    regexp: read("regexp", "#f3937a", "#c0391f"),
    escape: read("escape", "#f0b27a", "#b4530b"),
    namespace: read("namespace", "#a8d8e0", "#1f6f80"),
    macro: read("macro", "#e8a0e0", "#9a2a9a"),
  };
}

function tokenRules(s: Syntax): editor.ITokenThemeRule[] {
  const rule = (token: string, color: string, fontStyle?: string): editor.ITokenThemeRule => ({ token, foreground: strip(color), fontStyle });
  return [
    rule("", s.variable),
    rule("invalid", s.tag),

    rule("comment", s.comment, "italic"),
    rule("comment.doc", s.comment, "italic"),

    rule("keyword", s.keyword),
    rule("keyword.control", s.control),
    rule("keyword.flow", s.control),
    rule("keyword.other", s.keyword),
    rule("keyword.type", s.type),
    rule("keyword.json", s.constant),
    rule("storage", s.keyword),
    rule("operator", s.punctuation),
    rule("operators", s.punctuation),

    rule("identifier", s.variable),
    rule("identifier.property", s.property),
    rule("variable", s.variable),
    rule("variable.language", s.keyword, "italic"),
    rule("variable.predefined", s.function),
    rule("variable.parameter", s.parameter, "italic"),
    rule("constant", s.constant),
    rule("constant.language", s.constant),
    rule("predefined", s.function),

    rule("function", s.function),
    rule("method", s.function),
    rule("annotation", s.decorator),
    rule("decorator", s.decorator),
    rule("metatag", s.decorator),
    rule("macro", s.macro),

    rule("type", s.type),
    rule("type.identifier", s.type),
    rule("type.primitive", s.type, "italic"),
    rule("class", s.type),
    rule("struct", s.type),
    rule("interface", s.type),
    rule("enum", s.type),
    rule("typeParameter", s.type, "italic"),
    rule("namespace", s.namespace),

    rule("string", s.string),
    rule("string.escape", s.escape),
    rule("string.invalid", s.tag),
    rule("string.key.json", s.property),
    rule("string.value.json", s.string),
    rule("string.link", s.function, "underline"),
    rule("regexp", s.regexp),
    rule("regexp.escape", s.escape),

    rule("number", s.number),
    rule("number.hex", s.number),
    rule("number.float", s.number),

    rule("delimiter", s.punctuation),
    rule("delimiter.bracket", s.punctuation),
    rule("delimiter.parenthesis", s.punctuation),
    rule("delimiter.square", s.punctuation),
    rule("delimiter.angle", s.punctuation),
    rule("delimiter.tag", s.punctuation),

    rule("tag", s.tag),
    rule("tag.component", s.component),
    rule("attribute.name", s.attribute),
    rule("attribute.value", s.string),
    rule("key", s.property),

    rule("strong", s.variable, "bold"),
    rule("emphasis", s.variable, "italic"),
    rule("variable.source", s.string),

    // Semantic token types from language servers. Modifiers follow the type, as in `variable.readonly`.
    rule("parameter", s.parameter, "italic"),
    rule("property", s.property),
    rule("property.readonly", s.property),
    rule("enumMember", s.constant),
    rule("event", s.property),
    rule("label", s.namespace),
    rule("variable.readonly.defaultLibrary", s.type),
    rule("class.defaultLibrary", s.type),
    rule("function.defaultLibrary", s.function),
    rule("method.defaultLibrary", s.function),
    // rust-analyzer's own token types.
    rule("builtinType", s.type, "italic"),
    rule("selfKeyword", s.keyword, "italic"),
    rule("selfTypeKeyword", s.type),
    rule("lifetime", s.decorator, "italic"),
    rule("typeAlias", s.type),
    rule("union", s.type),
    rule("trait", s.type),
    rule("attribute", s.decorator),
    rule("attributeBracket", s.decorator),
    rule("builtinAttribute", s.decorator),
    rule("derive", s.decorator),
    rule("deriveHelper", s.decorator),
    rule("boolean", s.constant),
    rule("character", s.string),
    rule("escapeSequence", s.escape),
    rule("formatSpecifier", s.escape),
    rule("constParameter", s.constant),
    rule("toolModule", s.namespace),
    rule("crate", s.namespace),
    rule("punctuation", s.punctuation),
    rule("angle", s.punctuation),
    rule("brace", s.punctuation),
    rule("bracket", s.punctuation),
    rule("parenthesis", s.punctuation),
    rule("colon", s.punctuation),
    rule("comma", s.punctuation),
    rule("dot", s.punctuation),
    rule("semicolon", s.punctuation),
    rule("arithmetic", s.punctuation),
    rule("bitwise", s.punctuation),
    rule("comparison", s.punctuation),
    rule("logical", s.punctuation),
    rule("macroBang", s.macro),
    rule("unresolvedReference", s.variable, "underline"),
    // clangd and gopls extras.
    rule("concept", s.type),
    rule("modifier", s.keyword),
  ];
}

let lastPalette = "";
let applications = 0;
let requests = 0;
export function themeMetrics() { return { requests, applications }; }

export function applyMonacoTheme() {
  requests++;
  const light = document.documentElement.dataset.mode === "light";
  const page = cssColor("--app-zinc-950", light ? "#ffffff" : "#09090b");
  const panel = cssColor("--app-zinc-900", light ? "#f4f4f5" : "#18181b");
  const border = cssColor("--app-zinc-800", light ? "#e4e4e7" : "#27272a");
  const subtle = cssColor("--app-zinc-700", light ? "#d4d4d8" : "#3f3f46");
  const muted = cssColor("--app-zinc-600", "#52525b");
  const faint = cssColor("--app-zinc-500", "#71717a");
  const text = cssColor("--app-zinc-200", light ? "#27272a" : "#e4e4e7");
  const accent = cssColor("--app-sky-400", "#38bdf8");
  const violet = cssColor("--app-violet-300", light ? "#6d28d9" : "#c4b5fd");
  const emerald = cssColor("--app-emerald-400", "#34d399");
  const amber = cssColor("--app-amber-300", "#fcd34d");
  const red = cssColor("--app-red-400", "#f87171");
  const syntax = syntaxPalette(light);

  const palette = JSON.stringify([light, page, panel, border, subtle, muted, faint, text, accent, emerald, amber, red, syntax]);
  if (palette === lastPalette) return;
  monaco.editor.defineTheme(MONACO_THEME, {
    base: light ? "vs" : "vs-dark",
    inherit: true,
    rules: tokenRules(syntax),
    colors: {
      "editor.background": page,
      "editor.foreground": text,
      "editorGhostText.foreground": alpha(muted, 0.85),
      "editorLineNumber.foreground": alpha(muted, 0.8),
      "editorLineNumber.activeForeground": accent,
      "editorCursor.foreground": accent,
      "editor.selectionBackground": alpha(accent, light ? 0.22 : 0.26),
      "editor.inactiveSelectionBackground": alpha(accent, 0.12),
      // Monaco halves this opacity when drawing matches behind the text.
      "editor.selectionHighlightBackground": alpha(accent, light ? 0.28 : 0.34),
      "editor.selectionHighlightBorder": "#00000000",
      "editor.wordHighlightBackground": alpha(faint, 0.18),
      "editor.wordHighlightStrongBackground": alpha(accent, 0.16),
      "editor.wordHighlightTextBackground": alpha(faint, 0.18),
      "editor.lineHighlightBackground": alpha(panel, light ? 0.8 : 0.55),
      "editor.lineHighlightBorder": "#00000000",
      "editor.rangeHighlightBackground": alpha(accent, 0.08),
      "editor.findMatchBackground": alpha(amber, 0.38),
      "editor.findMatchBorder": alpha(amber, 0.7),
      "editor.findMatchHighlightBackground": alpha(amber, 0.16),
      "editor.foldBackground": alpha(accent, 0.06),
      "editorLink.activeForeground": accent,
      "editorIndentGuide.background1": alpha(border, light ? 1 : 0.75),
      "editorIndentGuide.activeBackground1": alpha(subtle, 1),
      "editorRuler.foreground": alpha(border, 0.9),
      "editorWhitespace.foreground": alpha(muted, 0.55),
      "editorCodeLens.foreground": faint,
      "editorInlayHint.foreground": faint,
      "editorInlayHint.background": alpha(panel, 0.9),
      "editorInlayHint.typeForeground": faint,
      "editorInlayHint.parameterForeground": faint,
      "editorGutter.background": page,
      "editorGutter.foldingControlForeground": faint,
      "editorBracketMatch.background": alpha(accent, 0.14),
      "editorBracketMatch.border": alpha(accent, 0.45),
      "editorError.foreground": red,
      "editorWarning.foreground": amber,
      "editorInfo.foreground": accent,
      "editorHint.foreground": alpha(faint, 0.9),
      "editorUnnecessaryCode.opacity": "#00000088",
      "editorWidget.background": panel,
      "editorWidget.foreground": text,
      "editorWidget.border": border,
      "editorWidget.resizeBorder": accent,
      "menu.background": panel,
      "menu.foreground": text,
      "menu.selectionBackground": alpha(accent, light ? 0.16 : 0.22),
      "menu.selectionForeground": text,
      "menu.selectionBorder": alpha(accent, 0.55),
      "menu.separatorBackground": border,
      "menu.border": border,
      "editorSuggestWidget.background": panel,
      "editorSuggestWidget.border": border,
      "editorSuggestWidget.foreground": text,
      "editorSuggestWidget.highlightForeground": accent,
      "editorSuggestWidget.focusHighlightForeground": accent,
      "editorSuggestWidget.selectedBackground": alpha(accent, light ? 0.16 : 0.2),
      "editorSuggestWidget.selectedForeground": text,
      "editorSuggestWidgetStatus.foreground": faint,
      "editorHoverWidget.background": panel,
      "editorHoverWidget.border": border,
      "editorHoverWidget.statusBarBackground": page,
      "editorHoverWidget.highlightForeground": accent,
      "textLink.foreground": accent,
      "textLink.activeForeground": accent,
      "textCodeBlock.background": page,
      "descriptionForeground": faint,
      "problemsErrorIcon.foreground": red,
      "problemsWarningIcon.foreground": amber,
      "problemsInfoIcon.foreground": accent,
      "editorLightBulb.foreground": amber,
      "editorLightBulbAutoFix.foreground": accent,
      "editorLightBulbAi.foreground": violet,
      "editorStickyScroll.background": page,
      "editorStickyScroll.shadow": alpha("#000000", light ? 0.08 : 0.35),
      "editorStickyScrollHover.background": panel,
      "peekView.border": accent,
      "peekViewEditor.background": panel,
      "peekViewEditorGutter.background": panel,
      "peekViewResult.background": page,
      "peekViewTitle.background": page,
      "peekViewResult.selectionBackground": alpha(accent, 0.2),
      "peekViewEditor.matchHighlightBackground": alpha(amber, 0.25),
      "peekViewResult.matchHighlightBackground": alpha(amber, 0.25),
      "list.hoverBackground": alpha(faint, 0.12),
      "list.activeSelectionBackground": alpha(accent, 0.2),
      "list.focusBackground": alpha(accent, 0.16),
      "list.highlightForeground": accent,
      "input.background": page,
      "input.border": border,
      "inputOption.activeBorder": accent,
      "focusBorder": alpha(accent, 0.6),
      "scrollbar.shadow": "#00000000",
      "scrollbarSlider.background": alpha(faint, 0.22),
      "scrollbarSlider.hoverBackground": alpha(faint, 0.38),
      "scrollbarSlider.activeBackground": alpha(faint, 0.5),
      "minimap.background": page,
      "minimapSlider.background": alpha(faint, 0.12),
      "editorOverviewRuler.border": "#00000000",
      "editorOverviewRuler.errorForeground": alpha(red, 0.8),
      "editorOverviewRuler.warningForeground": alpha(amber, 0.7),
      "stickyScroll.background": page,
      "diffEditor.insertedTextBackground": alpha(emerald, 0.16),
      "diffEditor.removedTextBackground": alpha(red, 0.16),
      "diffEditor.insertedLineBackground": alpha(emerald, 0.08),
      "diffEditor.removedLineBackground": alpha(red, 0.08),
      "editorGutter.addedBackground": emerald,
      "editorGutter.modifiedBackground": accent,
      "editorGutter.deletedBackground": red,
      "editorBracketHighlight.foreground1": syntax.attribute,
      "editorBracketHighlight.foreground2": syntax.keyword,
      "editorBracketHighlight.foreground3": syntax.function,
      "editorBracketHighlight.foreground4": syntax.type,
      "editorBracketHighlight.foreground5": syntax.control,
      "editorBracketHighlight.foreground6": syntax.number,
      "editorBracketHighlight.unexpectedBracket.foreground": red,
      "editorBracketPairGuide.activeBackground1": alpha(syntax.attribute, 0.5),
      "editorBracketPairGuide.activeBackground2": alpha(syntax.keyword, 0.5),
      "editorBracketPairGuide.activeBackground3": alpha(syntax.function, 0.5),
      "editorBracketPairGuide.activeBackground4": alpha(syntax.type, 0.5),
      "editorBracketPairGuide.activeBackground5": alpha(syntax.control, 0.5),
      "editorBracketPairGuide.activeBackground6": alpha(syntax.number, 0.5),
    },
  });
  monaco.editor.setTheme(MONACO_THEME);
  applications++;
  lastPalette = palette;
}

/** Re-applies the theme whenever the app theme or color mode attributes change. */
export function watchMonacoTheme() {
  let frame = 0;
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => applyMonacoTheme());
  };
  // Monaco writes styles into head itself. Observing those writes redefines the
  // theme over and over and retokenizes every attached editor.
  window.addEventListener("ce-ade-palette-change", schedule);
  schedule();
  return () => {
    window.removeEventListener("ce-ade-palette-change", schedule);
    cancelAnimationFrame(frame);
  };
}
