import type { CancellationToken, editor, IRange, languages } from "monaco-editor";
import {
  extractMissingSymbol,
  formatImportSpecifier,
  parseTsconfigAliases,
  planBatchImportEdits,
  planImportEdit,
  SUPPORTED_IMPORT_LANGUAGES,
  type AliasRule,
  type PlannedImport,
  type TextEditPlan,
} from "../import-edits";
import { relativeImport } from "../import-path";
import { relativeTo } from "../paths";
import { workspaceProjects } from "../stores/projects";
import { findSymbolExports, indexedFiles, readTextFile, type SymbolExport } from "../workbench-client";
import { monaco } from "./setup";

export const fixAllPaths = "quickfix.ceImport.all";
const IMPORT_ACTION_KIND = "quickfix.ceImport";
const EXPORT_CACHE_TTL_MS = 5_000;

type ExportCacheEntry = {
  versionId: number;
  timestamp: number;
  bySymbol: Map<string, SymbolExport[]>;
};

const exportCache = new Map<string, ExportCacheEntry>();
const aliasCache = new Map<string, Promise<AliasRule[]>>();

export function missingPath(model: editor.ITextModel, marker: editor.IMarkerData) {
  const code = typeof marker.code === "object" ? marker.code.value : marker.code;
  if (code !== "2307" && code !== "2792") return null;
  return /^(['"`])(\.{1,2}\/[^?\\]+)\1$/.exec(model.getValueInRange(marker))?.[2] ?? null;
}

export function missingSymbol(model: editor.ITextModel, marker: editor.IMarkerData): string | null {
  const code = typeof marker.code === "object" ? String(marker.code.value) : marker.code;
  const markerText = model.getValueInRange(marker);
  return extractMissingSymbol(model.getLanguageId(), code, marker.message, markerText);
}

export function isMissingImportMarker(model: editor.ITextModel, marker: editor.IMarkerData): boolean {
  return Boolean(missingPath(model, marker) || missingSymbol(model, marker));
}

export function touchesImport(model: editor.ITextModel, marker: editor.IMarker, range: IRange) {
  if (missingPath(model, marker)) {
    return range.startLineNumber <= marker.endLineNumber && range.endLineNumber >= marker.startLineNumber;
  }
  return monaco.Range.areIntersectingOrTouching(marker, range);
}

function replacements(from: string, files: string[], specifier: string) {
  const suffix = specifier.replace(/^(?:\.{1,2}\/)+/, "");
  const explicit = /\.(?:[cm]?[jt]sx?|json)$/.test(suffix);
  const matches = new Set<string>();
  for (const file of files) {
    if (file === from || !/\.(?:[cm]?[jt]sx?|json)$/.test(file)) continue;
    const target = explicit ? file : file.replace(/(?:\.d)?\.[jt]sx?$/, "").replace(/\/index$/, "");
    if (target !== suffix && !target.endsWith("/" + suffix)) continue;
    const path = relativeImport(from, target);
    if (path !== specifier) matches.add(path);
  }
  return [...matches];
}

export function resolveProjectLocation(project: string, model: editor.ITextModel) {
  const roots = workspaceProjects(project)?.map((item) => item.path) ?? [project];
  const root = roots.find((path) => relativeTo(path, model.uri.fsPath) !== null);
  if (!root) return null;
  const from = relativeTo(root, model.uri.fsPath);
  if (!from) return null;
  return { root, from };
}

function toMonacoEdit(model: editor.ITextModel, versionId: number, plan: TextEditPlan): languages.IWorkspaceTextEdit {
  return {
    resource: model.uri,
    versionId,
    textEdit: {
      range: new monaco.Range(plan.startLine, plan.startColumn, plan.endLine, plan.endColumn),
      text: plan.text,
    },
  };
}

async function getAliases(root: string, from: string, files: string[]): Promise<AliasRule[]> {
  const candidates: string[] = [];
  const parts = from.split("/").slice(0, -1);
  for (let i = parts.length; i >= 0; i--) {
    const dir = parts.slice(0, i).join("/");
    const tsconfig = dir ? `${dir}/tsconfig.json` : "tsconfig.json";
    if (files.includes(tsconfig)) {
      candidates.push(tsconfig);
      break;
    }
  }
  if (!candidates.length && files.includes("tsconfig.json")) {
    candidates.push("tsconfig.json");
  }
  const tsconfigPath = candidates[0];
  if (!tsconfigPath) return [];
  const cacheKey = `${root}\0${tsconfigPath}`;
  let pending = aliasCache.get(cacheKey);
  if (!pending) {
    pending = readTextFile(root, tsconfigPath)
      .then((file) => {
        const slash = tsconfigPath.lastIndexOf("/");
        const dir = slash >= 0 ? tsconfigPath.slice(0, slash) : "";
        return parseTsconfigAliases(dir, file.text);
      })
      .catch(() => []);
    aliasCache.set(cacheKey, pending);
  }
  return pending;
}

async function getSymbolExportsCached(
  root: string,
  from: string,
  language: string,
  symbols: string[],
  versionId: number,
): Promise<Map<string, SymbolExport[]>> {
  const cacheKey = `${root}\0${from}\0${language}`;
  const now = Date.now();
  const cached = exportCache.get(cacheKey);
  if (
    cached &&
    cached.versionId === versionId &&
    now - cached.timestamp < EXPORT_CACHE_TTL_MS &&
    symbols.every((sym) => cached.bySymbol.has(sym))
  ) {
    return cached.bySymbol;
  }

  const missing = symbols.filter(
    (sym) => !cached || cached.versionId !== versionId || now - cached.timestamp >= EXPORT_CACHE_TTL_MS || !cached.bySymbol.has(sym),
  );
  const results = await findSymbolExports(root, from, language, missing.length ? missing : symbols);
  const bySymbol =
    cached && cached.versionId === versionId && now - cached.timestamp < EXPORT_CACHE_TTL_MS
      ? new Map(cached.bySymbol)
      : new Map<string, SymbolExport[]>();
  for (const sym of missing) {
    if (!bySymbol.has(sym)) bySymbol.set(sym, []);
  }
  for (const item of results) {
    const list = bySymbol.get(item.symbol) ?? [];
    list.push(item);
    bySymbol.set(item.symbol, list);
  }
  exportCache.set(cacheKey, { versionId, timestamp: now, bySymbol });
  return bySymbol;
}

export type FallbackOptions = {
  skipSingleIfLspHasImport?: boolean;
  skipBatch?: boolean;
};

export async function provideFallbackImportActions(
  model: editor.ITextModel,
  range: IRange,
  context: { only?: string },
  token: CancellationToken,
  project: string,
  options: FallbackOptions = {},
): Promise<languages.CodeAction[]> {
  const location = resolveProjectLocation(project, model);
  if (!location) return [];
  const { root, from } = location;
  const language = model.getLanguageId();
  const isJsTs = ["typescript", "javascript", "typescriptreact", "javascriptreact", "vue", "svelte"].includes(language);

  const markers = monaco.editor.getModelMarkers({ resource: model.uri });
  const brokenPaths = new Map<number, { marker: editor.IMarker; specifier: string }>();
  const missingSymbols = new Map<number, { marker: editor.IMarker; symbol: string }>();

  for (const marker of markers) {
    const offset = model.getOffsetAt(monaco.Range.getStartPosition(marker));
    const specifier = isJsTs ? missingPath(model, marker) : null;
    if (specifier) {
      brokenPaths.set(offset, { marker, specifier });
      continue;
    }
    const sym = missingSymbol(model, marker);
    if (sym) {
      missingSymbols.set(offset, { marker, symbol: sym });
    }
  }

  const all = context.only === fixAllPaths;
  const pathList = [...brokenPaths.values()];
  const symbolList = [...missingSymbols.values()];
  const hasTouchedPath = pathList.some(({ marker }) => touchesImport(model, marker, range));
  const hasTouchedSymbol = symbolList.some(({ marker }) => touchesImport(model, marker, range));

  if (!pathList.length && !symbolList.length) return [];
  if (!all && !hasTouchedPath && !hasTouchedSymbol) return [];

  const versionId = model.getVersionId();
  const files = pathList.length || isJsTs ? await indexedFiles(root).catch(() => [] as string[]) : [];
  if (token.isCancellationRequested || model.isDisposed() || versionId !== model.getVersionId()) return [];

  const actions: languages.CodeAction[] = [];
  const batchPathEdits: languages.IWorkspaceTextEdit[] = [];

  for (const { marker, specifier } of pathList) {
    const paths = replacements(from, files, specifier);
    const literal = new monaco.Range(marker.startLineNumber, marker.startColumn + 1, marker.endLineNumber, marker.endColumn - 1);
    for (const text of paths) {
      const edit = { resource: model.uri, versionId, textEdit: { range: literal, text } };
      if (paths.length === 1) batchPathEdits.push(edit);
      if (!all && touchesImport(model, marker, range)) {
        actions.push({
          title: `Add import from '${text}'`,
          kind: IMPORT_ACTION_KIND,
          diagnostics: [marker],
          isPreferred: paths.length === 1,
          edit: { edits: [edit] },
        });
      }
    }
  }

  const uniqueSymbols = [...new Set(symbolList.map((item) => item.symbol))];
  const batchPlanned: PlannedImport[] = [];
  if (uniqueSymbols.length) {
    const [exportsBySymbol, aliases] = await Promise.all([
      getSymbolExportsCached(root, from, language, uniqueSymbols, versionId).catch(() => new Map<string, SymbolExport[]>()),
      isJsTs ? getAliases(root, from, files) : Promise.resolve([] as AliasRule[]),
    ]);
    if (token.isCancellationRequested || model.isDisposed() || versionId !== model.getVersionId()) return actions;

    const fileText = model.getValue();
    const touchedSymbols = new Set<string>();
    const seenBatchSymbols = new Set<string>();

    for (const { marker, symbol } of symbolList) {
      const candidates = exportsBySymbol.get(symbol) ?? [];
      const touched = !all && touchesImport(model, marker, range);
      const validSpecifiers: { candidate: SymbolExport; specifier: string }[] = [];
      const seenSpecs = new Set<string>();
      for (const candidate of candidates) {
        const specifier = formatImportSpecifier(language, from, candidate, fileText, aliases);
        if (!specifier || seenSpecs.has(specifier)) continue;
        seenSpecs.add(specifier);
        validSpecifiers.push({ candidate, specifier });
      }

      if (touched && !options.skipSingleIfLspHasImport && !touchedSymbols.has(symbol)) {
        touchedSymbols.add(symbol);
        validSpecifiers.forEach(({ candidate, specifier }, idx) => {
          const planned: PlannedImport = {
            symbol,
            specifier,
            exportKind: candidate.exportKind,
            typeOnly: candidate.typeOnly,
            container: candidate.container,
          };
          const plan = planImportEdit(language, fileText, planned);
          if (!plan) return;
          const verb = plan.isUpdate ? "Update" : "Add";
          actions.push({
            title: `${verb} import from '${specifier}'`,
            kind: IMPORT_ACTION_KIND,
            diagnostics: [marker],
            isPreferred: validSpecifiers.length === 1 && idx === 0,
            edit: { edits: [toMonacoEdit(model, versionId, plan)] },
          });
        });
      }

      if (!seenBatchSymbols.has(symbol) && validSpecifiers.length > 0) {
        seenBatchSymbols.add(symbol);
        const best = validSpecifiers[0];
        batchPlanned.push({
          symbol,
          specifier: best.specifier,
          exportKind: best.candidate.exportKind,
          typeOnly: best.candidate.typeOnly,
          container: best.candidate.container,
        });
      }
    }

    if (!options.skipBatch && (pathList.length + uniqueSymbols.length > 1 || all)) {
      const symbolPlans = planBatchImportEdits(language, fileText, batchPlanned);
      const combinedEdits = [...batchPathEdits, ...symbolPlans.map((plan) => toMonacoEdit(model, versionId, plan))];
      const totalFixable = batchPathEdits.length + batchPlanned.length;
      if (combinedEdits.length > 0 && (totalFixable > 1 || all)) {
        actions.push({
          title: "Add all missing imports",
          kind: fixAllPaths,
          edit: { edits: combinedEdits },
        });
      }
    }
  } else if (!options.skipBatch && batchPathEdits.length && (pathList.length > 1 || all)) {
    actions.push({
      title: "Add all missing imports",
      kind: fixAllPaths,
      edit: { edits: batchPathEdits },
    });
  }

  return actions;
}

export function registerImportActions(
  projectFor: (model: editor.ITextModel) => string | undefined,
  hasReadyLspCodeActions?: (model: editor.ITextModel) => boolean,
) {
  const provider: languages.CodeActionProvider = {
    async provideCodeActions(model, range, context, token) {
      const project = projectFor(model);
      if (!project) return;
      const lspReady = hasReadyLspCodeActions?.(model) ?? false;
      // When an active LSP serves code actions, lsp/providers.ts coordinates missing-symbol
      // fallback directly after inspecting the LSP response so actions are never duplicated.
      if (lspReady && context.only !== fixAllPaths) {
        const onlyBrokenPaths = monaco.editor
          .getModelMarkers({ resource: model.uri })
          .some((marker) => Boolean(missingPath(model, marker)) && touchesImport(model, marker, range));
        if (!onlyBrokenPaths) return;
      }
      const actions = await provideFallbackImportActions(model, range, context, token, project, {
        skipSingleIfLspHasImport: lspReady,
      });
      if (!actions.length) return;
      return { actions, dispose() {} };
    },
  };
  for (const language of SUPPORTED_IMPORT_LANGUAGES) {
    monaco.languages.registerCodeActionProvider(language, provider, {
      providedCodeActionKinds: [IMPORT_ACTION_KIND, fixAllPaths, "source.addMissingImports"],
    });
  }
}
