import type { editor, IMarkdownString, IPosition, IRange, languages } from "monaco-editor";
import type {
  LspDiagnostic,
  LspDocumentSymbol,
  LspHover,
  LspLocation,
  LspLocationLink,
  LspMarkedString,
  LspMarkupContent,
  LspPosition,
  LspRange,
  LspSymbolInformation,
  LspTextEdit,
} from "../../../../types/lsp";
import { monaco } from "../monaco/setup";

export function toLspPosition(position: IPosition): LspPosition {
  return { line: position.lineNumber - 1, character: position.column - 1 };
}

export function toLspRange(range: IRange): LspRange {
  return {
    start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
    end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
  };
}

export function toPosition(position: LspPosition): IPosition {
  return { lineNumber: position.line + 1, column: position.character + 1 };
}

export function toRange(range: LspRange): IRange {
  return {
    startLineNumber: range.start.line + 1,
    startColumn: range.start.character + 1,
    endLineNumber: range.end.line + 1,
    endColumn: range.end.character + 1,
  };
}

/** Servers write `file:///C:/x` or `file:///c%3A/x`. Monaco keys models by its own spelling. */
export function canonicalUri(uri: string) {
  const parsed = monaco.Uri.parse(uri);
  return parsed.scheme === "file" ? monaco.Uri.file(parsed.fsPath) : parsed;
}

export function modelForUri(uri: string): editor.ITextModel | null {
  const target = canonicalUri(uri);
  const direct = monaco.editor.getModel(target);
  if (direct) return direct;
  const wanted = target.toString().toLowerCase();
  return monaco.editor.getModels().find((model) => model.uri.toString().toLowerCase() === wanted) ?? null;
}

export function toMarkdown(value: string | LspMarkupContent | LspMarkedString | undefined): IMarkdownString | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return { value };
  if ("kind" in value) {
    return value.kind === "markdown" ? { value: value.value, supportThemeIcons: false } : { value: escapeMarkdown(value.value) };
  }
  return { value: `\`\`\`${value.language}\n${value.value}\n\`\`\`` };
}

export function toDocumentation(value: string | LspMarkupContent | undefined): string | IMarkdownString | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  return value.kind === "markdown" ? { value: value.value } : value.value;
}

function escapeMarkdown(text: string) {
  return text.replace(/[\\`*_{}[\]()#+\-.!<>]/g, "\\$&");
}

export function toHoverContents(hover: LspHover): IMarkdownString[] {
  const contents = Array.isArray(hover.contents) ? hover.contents : [hover.contents];
  return contents.map((item) => toMarkdown(item)).filter((item): item is IMarkdownString => !!item && item.value.trim().length > 0);
}

export function toTextEdit(edit: LspTextEdit): languages.TextEdit {
  return { range: toRange(edit.range), text: edit.newText };
}

export function toLocations(result: LspLocation | LspLocation[] | LspLocationLink[] | null | undefined): languages.LocationLink[] {
  if (!result) return [];
  const items = Array.isArray(result) ? result : [result];
  return items.map((item) => {
    if ("targetUri" in item) {
      return {
        uri: canonicalUri(item.targetUri),
        range: toRange(item.targetRange),
        targetSelectionRange: toRange(item.targetSelectionRange),
        originSelectionRange: item.originSelectionRange ? toRange(item.originSelectionRange) : undefined,
      };
    }
    return { uri: canonicalUri(item.uri), range: toRange(item.range) };
  });
}

export function locationUris(result: LspLocation | LspLocation[] | LspLocationLink[] | null | undefined) {
  if (!result) return [];
  const items = Array.isArray(result) ? result : [result];
  return items.map((item) => ("targetUri" in item ? item.targetUri : item.uri));
}

function severity(value: number | undefined) {
  switch (value) {
    case 2:
      return monaco.MarkerSeverity.Warning;
    case 3:
      return monaco.MarkerSeverity.Info;
    case 4:
      return monaco.MarkerSeverity.Hint;
    default:
      return monaco.MarkerSeverity.Error;
  }
}

export function toMarker(diagnostic: LspDiagnostic): editor.IMarkerData {
  const range = toRange(diagnostic.range);
  const href = diagnostic.codeDescription?.href;
  const code = diagnostic.code === undefined ? undefined : String(diagnostic.code);
  return {
    ...range,
    severity: severity(diagnostic.severity),
    message: diagnostic.message,
    source: diagnostic.source,
    code: code && href ? { value: code, target: monaco.Uri.parse(href) } : code,
    tags: diagnostic.tags?.filter((tag) => tag === 1 || tag === 2) as editor.IMarkerData["tags"],
    relatedInformation: diagnostic.relatedInformation?.map((info) => ({
      resource: canonicalUri(info.location.uri),
      message: info.message,
      ...toRange(info.location.range),
    })),
  };
}

/** LSP CompletionItemKind (1-based) to Monaco's enum. */
export function toCompletionKind(kind: number | undefined): languages.CompletionItemKind {
  const Kind = monaco.languages.CompletionItemKind;
  const table: Record<number, languages.CompletionItemKind> = {
    1: Kind.Text,
    2: Kind.Method,
    3: Kind.Function,
    4: Kind.Constructor,
    5: Kind.Field,
    6: Kind.Variable,
    7: Kind.Class,
    8: Kind.Interface,
    9: Kind.Module,
    10: Kind.Property,
    11: Kind.Unit,
    12: Kind.Value,
    13: Kind.Enum,
    14: Kind.Keyword,
    15: Kind.Snippet,
    16: Kind.Color,
    17: Kind.File,
    18: Kind.Reference,
    19: Kind.Folder,
    20: Kind.EnumMember,
    21: Kind.Constant,
    22: Kind.Struct,
    23: Kind.Event,
    24: Kind.Operator,
    25: Kind.TypeParameter,
  };
  return (kind && table[kind]) ?? Kind.Property;
}

/** LSP SymbolKind starts at File = 1; Monaco starts at File = 0 with the same order. */
export function toSymbolKind(kind: number): languages.SymbolKind {
  return Math.max(0, Math.min(25, kind - 1)) as languages.SymbolKind;
}

function symbolTags(tags: number[] | undefined): languages.SymbolTag[] {
  return tags?.includes(1) ? [monaco.languages.SymbolTag.Deprecated] : [];
}

export function toDocumentSymbols(result: (LspDocumentSymbol | LspSymbolInformation)[] | null): languages.DocumentSymbol[] {
  if (!result) return [];
  const convert = (symbol: LspDocumentSymbol): languages.DocumentSymbol => ({
    name: symbol.name,
    detail: symbol.detail ?? "",
    kind: toSymbolKind(symbol.kind),
    tags: symbolTags(symbol.tags),
    range: toRange(symbol.range),
    selectionRange: toRange(symbol.selectionRange),
    children: symbol.children?.map(convert),
  });
  return result.map((symbol) => {
    if ("location" in symbol) {
      const range = toRange(symbol.location.range);
      return {
        name: symbol.name,
        detail: "",
        kind: toSymbolKind(symbol.kind),
        tags: symbolTags(symbol.tags),
        containerName: symbol.containerName,
        range,
        selectionRange: range,
      };
    }
    return convert(symbol);
  });
}

const EXTENSION_LANGUAGES: Record<string, string> = {
  tsx: "typescriptreact",
  jsx: "javascriptreact",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
};

/** Monaco folds `.tsx` into `typescript`; servers want the React ids for JSX parsing. */
export function lspLanguageId(model: editor.ITextModel) {
  const path = model.uri.path;
  const dot = path.lastIndexOf(".");
  const extension = dot < 0 ? "" : path.slice(dot + 1).toLowerCase();
  return EXTENSION_LANGUAGES[extension] ?? model.getLanguageId();
}
