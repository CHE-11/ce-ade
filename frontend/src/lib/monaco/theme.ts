import * as monaco from "monaco-editor";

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

export function applyMonacoTheme() {
  const light = document.documentElement.dataset.mode === "light";
  const page = cssColor("--app-zinc-950", light ? "#ffffff" : "#09090b");
  const panel = cssColor("--app-zinc-900", light ? "#f4f4f5" : "#18181b");
  const border = cssColor("--app-zinc-800", light ? "#e4e4e7" : "#27272a");
  const muted = cssColor("--app-zinc-600", "#52525b");
  const faint = cssColor("--app-zinc-500", "#71717a");
  const text = cssColor("--app-zinc-200", light ? "#27272a" : "#e4e4e7");
  const accent = cssColor("--app-sky-400", "#38bdf8");
  const violet = cssColor("--app-violet-300", "#c4b5fd");
  const emerald = cssColor("--app-emerald-400", "#34d399");
  const amber = cssColor("--app-amber-300", "#fcd34d");
  const red = cssColor("--app-red-400", "#f87171");
  const sky = cssColor("--app-sky-300", "#7dd3fc");

  monaco.editor.defineTheme(MONACO_THEME, {
    base: light ? "vs" : "vs-dark",
    inherit: true,
    rules: [
      { token: "", foreground: strip(text) },
      { token: "comment", foreground: strip(faint), fontStyle: "italic" },
      { token: "keyword", foreground: strip(violet) },
      { token: "storage", foreground: strip(violet) },
      { token: "string", foreground: strip(emerald) },
      { token: "number", foreground: strip(amber) },
      { token: "regexp", foreground: strip(red) },
      { token: "type", foreground: strip(sky) },
      { token: "type.identifier", foreground: strip(sky) },
      { token: "tag", foreground: strip(accent) },
      { token: "attribute.name", foreground: strip(amber) },
      { token: "attribute.value", foreground: strip(emerald) },
      { token: "delimiter", foreground: strip(faint) },
      { token: "variable.predefined", foreground: strip(accent) },
      { token: "key", foreground: strip(accent) },
      { token: "string.key.json", foreground: strip(accent) },
      { token: "string.value.json", foreground: strip(emerald) },
    ],
    colors: {
      "editor.background": page,
      "editor.foreground": text,
      "editorLineNumber.foreground": muted,
      "editorLineNumber.activeForeground": text,
      "editorCursor.foreground": accent,
      "editor.selectionBackground": alpha(accent, 0.28),
      "editor.inactiveSelectionBackground": alpha(accent, 0.14),
      "editor.lineHighlightBackground": alpha(panel, 0.7),
      "editor.lineHighlightBorder": "#00000000",
      "editor.findMatchBackground": alpha(amber, 0.35),
      "editor.findMatchHighlightBackground": alpha(amber, 0.18),
      "editorIndentGuide.background1": alpha(border, 0.9),
      "editorIndentGuide.activeBackground1": muted,
      "editorWhitespace.foreground": alpha(muted, 0.6),
      "editorGutter.background": page,
      "editorWidget.background": panel,
      "editorWidget.border": border,
      "editorSuggestWidget.background": panel,
      "editorSuggestWidget.border": border,
      "editorSuggestWidget.selectedBackground": alpha(accent, 0.22),
      "editorHoverWidget.background": panel,
      "editorHoverWidget.border": border,
      "input.background": page,
      "input.border": border,
      "focusBorder": alpha(accent, 0.6),
      "scrollbarSlider.background": alpha(faint, 0.25),
      "scrollbarSlider.hoverBackground": alpha(faint, 0.4),
      "scrollbarSlider.activeBackground": alpha(faint, 0.55),
      "minimap.background": page,
      "editorOverviewRuler.border": "#00000000",
      "stickyScroll.background": page,
      "editorStickyScroll.background": page,
      "editorStickyScrollHover.background": panel,
      "diffEditor.insertedTextBackground": alpha(emerald, 0.16),
      "diffEditor.removedTextBackground": alpha(red, 0.16),
      "diffEditor.insertedLineBackground": alpha(emerald, 0.08),
      "diffEditor.removedLineBackground": alpha(red, 0.08),
      "editorGutter.addedBackground": emerald,
      "editorGutter.modifiedBackground": accent,
      "editorGutter.deletedBackground": red,
      "editorBracketHighlight.foreground1": amber,
      "editorBracketHighlight.foreground2": violet,
      "editorBracketHighlight.foreground3": sky,
    },
  });
  monaco.editor.setTheme(MONACO_THEME);
}

/** Re-applies the theme whenever the app theme or color mode attributes change. */
export function watchMonacoTheme() {
  let frame = 0;
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => applyMonacoTheme());
  };
  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-mode", "style"] });
  // The settings folder's ce-ade.css is injected as a <style> element and can override the palette.
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
  };
}
