import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/jetbrains-mono/wght-italic.css";
import { registerAgentHoverAction } from "./agent-hover-action";
import { registerGrammars } from "./grammars";
import { BUNDLED_EDITOR_FONT } from "./options";
import { applyMonacoTheme } from "./theme";
import { registerTagRenaming } from "./tag-renaming";

let ready = false;

// Mode configuration is read when Monaco registers providers. Update the
// running diagnostics adapter too when a language server starts or stops.
export function configureDiagnostics(language: "typescript" | "javascript", serverReady: boolean) {
  const defaults = language === "typescript" ? monaco.typescript.typescriptDefaults : monaco.typescript.javascriptDefaults;
  defaults.setDiagnosticsOptions({
    noSemanticValidation: serverReady,
    noSyntaxValidation: serverReady,
    noSuggestionDiagnostics: serverReady,
    // Monaco only sees loaded files. The missing-import watcher checks relative imports on disk.
    diagnosticCodesToIgnore: [2307, 2792, 2875, 7016],
  });
}

/** Workers are bundled by Vite, so the editor never loads code from a CDN. */
export function setupMonaco() {
  if (ready) {
    return monaco;
  }
  ready = true;
  self.MonacoEnvironment = {
    getWorker(_workerId: string, label: string) {
      if (label === "json") return new JsonWorker();
      if (label === "css" || label === "scss" || label === "less") return new CssWorker();
      if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
      if (label === "typescript" || label === "javascript") return new TsWorker();
      return new EditorWorker();
    },
  };
  configureDiagnostics("typescript", false);
  configureDiagnostics("javascript", false);
  const compiler = {
    target: monaco.typescript.ScriptTarget.ESNext,
    module: monaco.typescript.ModuleKind.ESNext,
    moduleResolution: monaco.typescript.ModuleResolutionKind.NodeJs,
    jsx: monaco.typescript.JsxEmit.ReactJSX,
    allowJs: true,
    checkJs: true,
    allowNonTsExtensions: true,
    esModuleInterop: true,
  };
  monaco.typescript.typescriptDefaults.setCompilerOptions(compiler);
  monaco.typescript.javascriptDefaults.setCompilerOptions(compiler);
  // The workbench definition provider also resolves imports outside the worker's loaded models.
  for (const defaults of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
    defaults.setModeConfiguration({ ...defaults.modeConfiguration, definitions: false });
  }
  monaco.json.jsonDefaults.setDiagnosticsOptions({ validate: true, allowComments: true, trailingCommas: "ignore" });
  registerGrammars();
  registerTagRenaming();
  monaco.languages.onLanguage("typescript", loadEmbeddedLanguages);
  monaco.languages.onLanguage("javascript", loadEmbeddedLanguages);
  applyMonacoTheme();
  registerAgentHoverAction();
  // Monaco measures character widths once; an editor created before the font arrived would misplace the cursor.
  void Promise.all([document.fonts.load(`14px "${BUNDLED_EDITOR_FONT}"`), document.fonts.load(`italic 14px "${BUNDLED_EDITOR_FONT}"`)])
    .then(() => monaco.editor.remeasureFonts())
    .catch(() => undefined);
  return monaco;
}

export { monaco };

let embeddedLanguages: Promise<void> | undefined;
function loadEmbeddedLanguages() {
  embeddedLanguages ??= Promise.all([import("./embedded-css"), import("./styled-jsx")])
    .then(([{ registerEmbeddedCss }, { styledJsx }]) => {
      registerEmbeddedCss("styled-jsx", ["javascript", "typescript"], styledJsx);
    });
}
