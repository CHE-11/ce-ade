import type { editor } from "monaco-editor";
import { relativeTo } from "../paths";
import { workspaceProjects } from "../stores/projects";
import { statPath } from "../workbench-client";
import { monaco } from "./setup";

const OWNER = "typescript-missing-imports";
const extensions = [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".json"];
const watchers = new Map<editor.ITextModel, { project: string; refresh: () => void }>();

async function missingOnDisk(project: string, uri: string, specifier: string) {
  const url = new URL(specifier.split("/").map(encodeURIComponent).join("/"), uri);
  const target = monaco.Uri.parse(url.href).fsPath;
  const roots = workspaceProjects(project)?.map((item) => item.path) ?? [project];
  for (const root of roots) {
    const path = relativeTo(root, target);
    if (path === null) continue;
    const stem = path.replace(/\/$/, "");
    const child = stem ? `${stem}/` : "";
    const jsSuffix = /\.(mjs|cjs|jsx?)$/.exec(stem);
    const sourceExtensions = jsSuffix?.[1] === "mjs" ? [".mts", ".d.mts"]
      : jsSuffix?.[1] === "cjs" ? [".cts", ".d.cts"] : extensions;
    const base = jsSuffix ? stem.slice(0, -jsSuffix[0].length) : stem;
    const candidates = [path, ...sourceExtensions.map((ext) => base + ext),
      ...extensions.map((ext) => `${child}index${ext}`), `${child}package.json`];
    const results = await Promise.all([...new Set(candidates)].map((candidate) => statPath(root, candidate)));
    return results.every((stat) => !stat.exists || stat.folder);
  }
  return false;
}

/** Report relative imports Monaco could not resolve and whose targets are missing on disk. */
export function watchMissingImports(project: string, model: editor.ITextModel, serverPublished: () => boolean) {
  const language = model.getLanguageId();
  if (watchers.has(model) || (language !== "typescript" && language !== "javascript")) return;
  let generation = 0;
  let timer = 0;
  const refresh = () => {
    const request = ++generation;
    window.clearTimeout(timer);
    if (serverPublished()) {
      monaco.editor.setModelMarkers(model, OWNER, []);
      return;
    }
    timer = window.setTimeout(() => {
      void (async () => {
        const getWorker = language === "typescript" ? monaco.typescript.getTypeScriptWorker : monaco.typescript.getJavaScriptWorker;
        const worker = await (await getWorker())(model.uri);
        const uri = model.uri.toString();
        const diagnostics = await worker.getSemanticDiagnostics(uri);
        if (request !== generation || model.isDisposed()) return;
        const checks = new Map<string, Promise<boolean>>();
        const markers = await Promise.all(diagnostics.map(async (diagnostic): Promise<editor.IMarkerData | null> => {
          if ((diagnostic.code !== 2307 && diagnostic.code !== 2792) || diagnostic.start === undefined || !diagnostic.length) return null;
          const start = model.getPositionAt(diagnostic.start);
          const end = model.getPositionAt(diagnostic.start + diagnostic.length);
          const range = monaco.Range.fromPositions(start, end);
          const literal = model.getValueInRange(range);
          const specifier = /^(['"`])(\.{1,2}\/[^?\\]+)\1$/.exec(literal)?.[2];
          if (!specifier) return null;
          let missing = checks.get(specifier);
          if (!missing) {
            missing = missingOnDisk(project, uri, specifier).catch(() => false);
            checks.set(specifier, missing);
          }
          if (!(await missing)) return null;
          return { ...range, severity: monaco.MarkerSeverity.Error, source: "ts", code: String(diagnostic.code),
            message: `Cannot find module '${specifier}' or its corresponding type declarations.` };
        }));
        if (request === generation && !model.isDisposed() && !serverPublished()) {
          monaco.editor.setModelMarkers(model, OWNER, markers.filter((marker) => marker !== null));
        }
      })().catch(() => undefined);
    }, 300);
  };
  watchers.set(model, { project, refresh });
  const change = model.onDidChangeContent(refresh);
  model.onWillDispose(() => {
    generation++;
    window.clearTimeout(timer);
    change.dispose();
    watchers.delete(model);
  });
  refresh();
}

export function refreshMissingImports(target: string | editor.ITextModel) {
  if (typeof target === "string") {
    for (const { project, refresh } of watchers.values()) {
      if (project === target) refresh();
    }
  } else {
    watchers.get(target)?.refresh();
  }
}
