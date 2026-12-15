import { relativeImport } from "./import-path";

export const SUPPORTED_IMPORT_LANGUAGES = [
  "typescript",
  "javascript",
  "python",
  "rust",
  "go",
  "java",
  "kotlin",
  "csharp",
  "c",
  "cpp",
  "php",
  "vue",
  "svelte",
] as const;

export type SupportedImportLanguage = (typeof SUPPORTED_IMPORT_LANGUAGES)[number];

export type SymbolExportLike = {
  symbol: string;
  path: string;
  packageSpecifier: string | null;
  exportKind: string;
  typeOnly: boolean;
  container: string | null;
};

export type AliasRule = {
  prefix: string;
  targetDir: string;
};

export type PlannedImport = {
  symbol: string;
  specifier: string;
  exportKind: string;
  typeOnly: boolean;
  container?: string | null;
};

export type TextEditPlan = {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  text: string;
  isUpdate: boolean;
};

const VALID_IDENT = /^[A-Za-z_$][\w$]*$/;

function isValidIdent(value: string | undefined): value is string {
  return !!value && VALID_IDENT.test(value);
}

function isJsTsLanguage(languageId: string) {
  return (
    languageId === "typescript" ||
    languageId === "javascript" ||
    languageId === "typescriptreact" ||
    languageId === "javascriptreact" ||
    languageId === "vue" ||
    languageId === "svelte"
  );
}

function isTsLanguage(languageId: string) {
  return languageId === "typescript" || languageId === "typescriptreact" || languageId === "vue" || languageId === "svelte";
}

const TS_MISSING_CODES = new Set(["2304", "2552", "2686", "2503", "18004", "2833", "2305"]);

export function extractMissingSymbol(
  languageId: string,
  code: string | undefined,
  message: string,
  markerText?: string,
): string | null {
  const cleanMarker = markerText?.trim();

  if (isJsTsLanguage(languageId)) {
    const msgMatch =
      /Cannot find (?:name|namespace) '([A-Za-z_$][\w$]*)'/.exec(message) ??
      /No value exists in scope for the shorthand property '([A-Za-z_$][\w$]*)'/.exec(message) ??
      /shorthand property '([A-Za-z_$][\w$]*)'/.exec(message) ??
      /'([A-Za-z_$][\w$]*)' refers to a UMD global/.exec(message) ??
      /has no exported member named '([A-Za-z_$][\w$]*)'/.exec(message) ??
      /Did you mean '([A-Za-z_$][\w$]*)'/.exec(message);
    if (msgMatch && isValidIdent(msgMatch[1]) && (!code || TS_MISSING_CODES.has(code) || /Cannot find (?:name|namespace)/.test(message))) {
      if (message.includes("has no exported member named")) {
        return isValidIdent(cleanMarker) ? cleanMarker : msgMatch[1];
      }
      if (message.includes("Did you mean")) {
        return isValidIdent(cleanMarker) ? cleanMarker : null;
      }
      return msgMatch[1];
    }
    if (code && TS_MISSING_CODES.has(code) && isValidIdent(cleanMarker)) {
      return cleanMarker;
    }
    return null;
  }

  if (languageId === "python") {
    const match =
      /"([A-Za-z_]\w*)" is not defined/.exec(message) ??
      /Undefined name [`'‘]([A-Za-z_]\w*)[`'’]/.exec(message) ??
      /name '([A-Za-z_]\w*)' is not defined/.exec(message);
    return match?.[1] ?? (isValidIdent(cleanMarker) && /not defined|Undefined name/i.test(message) ? cleanMarker : null);
  }

  if (languageId === "rust") {
    const match =
      /cannot find (?:type|value|struct|trait|function|macro|crate or module) `([A-Za-z_]\w*)`/.exec(message) ??
      /use of undeclared (?:type|crate or module) `([A-Za-z_]\w*)`/.exec(message);
    if (match?.[1]) return match[1];
    if (/not found in this scope/i.test(message) && isValidIdent(cleanMarker)) return cleanMarker;
    return null;
  }

  if (languageId === "go") {
    const match =
      /undefined:\s*([A-Za-z_]\w*)/.exec(message) ??
      /undeclared name:\s*([A-Za-z_]\w*)/.exec(message);
    return match?.[1] ?? null;
  }

  if (languageId === "java" || languageId === "kotlin") {
    const match =
      /Unresolved reference:\s*([A-Za-z_]\w*)/.exec(message) ??
      /([A-Za-z_]\w*) cannot be resolved/.exec(message);
    if (match?.[1]) return match[1];
    if (/cannot find symbol/i.test(message) && isValidIdent(cleanMarker)) return cleanMarker;
    return null;
  }

  if (languageId === "csharp") {
    const match =
      /type or namespace name '([A-Za-z_]\w*)'/.exec(message) ??
      /name '([A-Za-z_]\w*)' does not exist/.exec(message);
    return match?.[1] ?? null;
  }

  if (languageId === "c" || languageId === "cpp") {
    const match =
      /use of undeclared identifier '([A-Za-z_]\w*)'/.exec(message) ??
      /unknown type name '([A-Za-z_]\w*)'/.exec(message) ??
      /'([A-Za-z_]\w*)' was not declared/.exec(message);
    return match?.[1] ?? null;
  }

  if (languageId === "php") {
    const match = /Undefined (?:type|class|function|constant) '?([A-Za-z_]\w*)'?/i.exec(message);
    return match?.[1] ?? null;
  }

  return null;
}

function stripJsonCommentsAndTrailingCommas(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function normalizePosix(path: string) {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

export function parseTsconfigAliases(tsconfigDir: string, rawJsonc: string): AliasRule[] {
  try {
    const parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(rawJsonc)) as {
      compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
    };
    const paths = parsed?.compilerOptions?.paths;
    if (!paths || typeof paths !== "object") return [];
    const dir = normalizePosix(tsconfigDir);
    const base = parsed.compilerOptions?.baseUrl ?? ".";
    const resolvedBase = normalizePosix(dir ? `${dir}/${base}` : base);
    const rules: AliasRule[] = [];
    for (const [pattern, targets] of Object.entries(paths)) {
      if (!Array.isArray(targets) || !targets.length) continue;
      if (!pattern.endsWith("/*")) continue;
      const prefix = pattern.slice(0, -1); // e.g. "@/"
      const firstTarget = targets[0];
      if (typeof firstTarget !== "string" || !firstTarget.endsWith("/*")) continue;
      const targetStem = firstTarget.slice(0, -1).replace(/^\.\//, "");
      const targetDir = normalizePosix(resolvedBase ? `${resolvedBase}/${targetStem}` : targetStem);
      rules.push({ prefix, targetDir: targetDir ? `${targetDir}/` : "" });
    }
    return rules.sort((a, b) => b.targetDir.length - a.targetDir.length);
  } catch {
    return [];
  }
}

function stripJsTsExtension(path: string, keepExtension: boolean): string {
  if (keepExtension) return path;
  return path.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "");
}

function fileUsesExplicitExtensions(fileText: string): boolean {
  return /\bfrom\s+['"]\.{1,2}\/[^'"]+\.(?:[cm]?[jt]sx?)['"]/.test(fileText);
}

function pathDepth(specifier: string): number {
  let depth = 0;
  let rest = specifier;
  while (rest.startsWith("../")) {
    depth++;
    rest = rest.slice(3);
  }
  return depth;
}

export function formatImportSpecifier(
  languageId: string,
  currentPath: string,
  candidate: SymbolExportLike,
  fileText: string,
  aliases: AliasRule[] = [],
): string | null {
  if (isJsTsLanguage(languageId)) {
    if (candidate.packageSpecifier) return candidate.packageSpecifier;
    const explicitExt = fileUsesExplicitExtensions(fileText);
    const cleanTarget = stripJsTsExtension(candidate.path, explicitExt);
    const relative = relativeImport(currentPath, cleanTarget);
    const matchedAlias = aliases.find((rule) =>
      rule.targetDir ? cleanTarget.startsWith(rule.targetDir) : true,
    );
    if (matchedAlias) {
      const aliasSpec = matchedAlias.prefix + cleanTarget.slice(matchedAlias.targetDir.length);
      if (fileText.includes(matchedAlias.prefix) || pathDepth(relative) >= 2) {
        return aliasSpec;
      }
    }
    return relative;
  }

  if (languageId === "python") {
    if (candidate.packageSpecifier) return candidate.packageSpecifier;
    let mod = candidate.path.replace(/\\/g, "/");
    if (mod.startsWith("src/")) mod = mod.slice(4);
    mod = mod.replace(/\.pyi?$/, "").replace(/\/__init__$/, "");
    return mod ? mod.split("/").join(".") : null;
  }

  if (languageId === "rust") {
    if (candidate.packageSpecifier) return candidate.packageSpecifier;
    let rel = candidate.path.replace(/\\/g, "/");
    const srcIdx = rel.lastIndexOf("/src/");
    if (srcIdx >= 0) rel = rel.slice(srcIdx + 5);
    else if (rel.startsWith("src/")) rel = rel.slice(4);
    rel = rel.replace(/\.rs$/, "");
    if (rel === "lib" || rel === "main") {
      return `crate::${candidate.symbol}`;
    }
    rel = rel.replace(/\/mod$/, "");
    const modPath = rel.split("/").filter(Boolean).join("::");
    return modPath ? `crate::${modPath}::${candidate.symbol}` : `crate::${candidate.symbol}`;
  }

  if (languageId === "go") {
    if (candidate.packageSpecifier) return candidate.packageSpecifier;
    const idx = candidate.path.lastIndexOf("/");
    return idx >= 0 ? candidate.path.slice(0, idx) : candidate.container ?? null;
  }

  if (languageId === "java" || languageId === "kotlin") {
    if (candidate.packageSpecifier) return candidate.packageSpecifier;
    return candidate.container ? `${candidate.container}.${candidate.symbol}` : null;
  }

  if (languageId === "csharp") {
    return candidate.packageSpecifier ?? candidate.container ?? null;
  }

  if (languageId === "c" || languageId === "cpp") {
    if (candidate.packageSpecifier) return candidate.packageSpecifier;
    return relativeImport(currentPath, candidate.path).replace(/^\.\//, "");
  }

  if (languageId === "php") {
    if (candidate.packageSpecifier) return candidate.packageSpecifier;
    return candidate.container ? `${candidate.container}\\${candidate.symbol}` : candidate.symbol;
  }

  return null;
}

type LineIndex = {
  lines: string[];
  eol: "\r\n" | "\n";
  offsets: number[];
};

function buildLineIndex(text: string): LineIndex {
  const eol: "\r\n" | "\n" = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const offsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length + eol.length;
  }
  return { lines, eol, offsets };
}

function positionAt(index: LineIndex, offset: number): { line: number; column: number } {
  let lo = 0;
  let hi = index.offsets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (index.offsets[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  const lineIdx = Math.max(0, hi);
  return { line: lineIdx + 1, column: offset - index.offsets[lineIdx] + 1 };
}

function detectJsTsStyle(fileText: string) {
  const singleMatch = fileText.match(/\bfrom\s+'[^']+'\s*(;?)/);
  const doubleMatch = fileText.match(/\bfrom\s+"[^"]+"\s*(;?)/);
  const sample = singleMatch ?? doubleMatch;
  const quote = singleMatch && !doubleMatch ? "'" : doubleMatch && !singleMatch ? '"' : singleMatch ? "'" : '"';
  const semi = sample ? sample[1] : ";";
  return { quote, semi };
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findJsTsInsertLine(lines: string[]): number {
  let i = 0;
  if (lines[0]?.startsWith("#!")) i = 1;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("//")) {
      i++;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      while (i < lines.length && !lines[i].includes("*/")) i++;
      i++;
      continue;
    }
    if (/^['"]use (?:client|server|strict)['"];?$/.test(trimmed)) {
      i++;
      continue;
    }
    break;
  }

  let lastImportEnd = -1;
  let k = i;
  while (k < lines.length) {
    const trimmed = lines[k].trim();
    if (!trimmed || trimmed.startsWith("//")) {
      k++;
      continue;
    }
    if (/^import\b/.test(trimmed)) {
      let end = k;
      while (end < lines.length && !/\bfrom\s+['"][^'"]+['"]/.test(lines[end]) && !/^import\s+['"][^'"]+['"]/.test(lines[end])) {
        if (lines[end].includes(";")) break;
        end++;
      }
      lastImportEnd = Math.min(end, lines.length - 1);
      k = lastImportEnd + 1;
      continue;
    }
    break;
  }

  return lastImportEnd >= 0 ? lastImportEnd + 2 : i + 1;
}

type ExistingJsImport = {
  fullStart: number;
  fullEnd: number;
  isTypeOnly: boolean;
  defaultIdent: string | null;
  namespaceIdent: string | null;
  namedStart: number | null;
  namedEnd: number | null;
  namedItems: string[];
};

function findExistingJsTsImport(fileText: string, specifier: string): ExistingJsImport | null {
  const escapedSpec = escapeRegExp(specifier);
  const pattern = new RegExp(
    `^[ \\t]*import\\s+(?:(type)\\s+)?([^;\\r\\n]*?|\\{[\\s\\S]*?\\}|[A-Za-z_$][\\w$]*\\s*,\\s*\\{[\\s\\S]*?\\})\\s+from\\s+['"]${escapedSpec}['"][ \\t]*;?`,
    "gm",
  );
  const match = pattern.exec(fileText);
  if (!match) return null;
  const fullStart = match.index;
  const fullEnd = fullStart + match[0].length;
  const isTypeOnly = Boolean(match[1]);
  const clause = match[2].trim();

  const braceStart = match[0].indexOf("{");
  const braceEnd = braceStart >= 0 ? match[0].indexOf("}", braceStart) : -1;
  let namedStart: number | null = null;
  let namedEnd: number | null = null;
  const namedItems: string[] = [];
  if (braceStart >= 0 && braceEnd > braceStart) {
    namedStart = fullStart + braceStart;
    namedEnd = fullStart + braceEnd;
    const rawNamed = match[0].slice(braceStart + 1, braceEnd);
    for (const part of rawNamed.split(",")) {
      const cleaned = part.trim();
      if (cleaned) namedItems.push(cleaned);
    }
  }

  let defaultIdent: string | null = null;
  let namespaceIdent: string | null = null;
  const nsMatch = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(clause);
  if (nsMatch) {
    namespaceIdent = nsMatch[1];
  } else {
    const beforeBrace = braceStart >= 0 ? clause.split("{")[0].replace(/,$/, "").trim() : clause;
    if (VALID_IDENT.test(beforeBrace)) {
      defaultIdent = beforeBrace;
    }
  }

  return { fullStart, fullEnd, isTypeOnly, defaultIdent, namespaceIdent, namedStart, namedEnd, namedItems };
}

function namedItemMatches(item: string, symbol: string): boolean {
  const stripped = item.replace(/^type\s+/, "").trim();
  const local = stripped.includes(" as ") ? stripped.split(/\s+as\s+/)[1].trim() : stripped;
  return local === symbol;
}

function planJsTsBatchForSpecifier(
  languageId: string,
  fileText: string,
  index: LineIndex,
  specifier: string,
  items: PlannedImport[],
): { edit: TextEditPlan | null; isNewLine: boolean } {
  const tsMode = isTsLanguage(languageId);
  const { quote, semi } = detectJsTsStyle(fileText);
  const existing = findExistingJsTsImport(fileText, specifier);

  const wantDefaults = items.filter((item) => item.exportKind === "default");
  const wantNamed = items.filter((item) => item.exportKind !== "default");

  if (existing && !existing.namespaceIdent) {
    // Can merge named imports or default import into the existing import statement.
    const canMergeIntoTypeImport = existing.isTypeOnly ? items.every((item) => item.typeOnly) : true;
    if (canMergeIntoTypeImport) {
      const newNamedTokens: string[] = [];
      for (const item of wantNamed) {
        if (existing.namedItems.some((entry) => namedItemMatches(entry, item.symbol))) continue;
        const prefix = tsMode && item.typeOnly && !existing.isTypeOnly ? "type " : "";
        newNamedTokens.push(`${prefix}${item.symbol}`);
      }
      const needDefault = wantDefaults.find((item) => !existing.defaultIdent && item.symbol !== existing.defaultIdent);

      if (!newNamedTokens.length && !needDefault) {
        return { edit: null, isNewLine: false };
      }

      if (existing.namedStart !== null && existing.namedEnd !== null && !needDefault && newNamedTokens.length) {
        const inner = fileText.slice(existing.namedStart + 1, existing.namedEnd);
        const multiline = inner.includes("\n");
        if (multiline) {
          const lines = inner.split(/\r?\n/);
          const lastItemLineIdx = [...lines].reverse().findIndex((line) => line.trim().length > 0);
          const indentMatch = lines.find((line) => line.trim().length > 0)?.match(/^([ \t]*)/);
          const indent = indentMatch ? indentMatch[1] : "  ";
          const trailingComma = inner.trimEnd().endsWith(",");
          const insertText = (trailingComma ? "" : ",") + index.eol + newNamedTokens.map((t) => `${indent}${t},`).join(index.eol);
          let insertOffset = existing.namedEnd;
          if (lastItemLineIdx >= 0) {
            const targetIdx = lines.length - 1 - lastItemLineIdx;
            let relOffset = 0;
            for (let li = 0; li <= targetIdx; li++) {
              relOffset += lines[li].length + (li < targetIdx ? 1 : 0);
            }
            insertOffset = existing.namedStart + 1 + relOffset;
          }
          const pos = positionAt(index, insertOffset);
          return {
            edit: { startLine: pos.line, startColumn: pos.column, endLine: pos.line, endColumn: pos.column, text: insertText, isUpdate: true },
            isNewLine: false,
          };
        }
        const trimmedInner = inner.trim();
        const leadingSpace = inner.startsWith(" ") ? " " : "";
        const trailingSpace = inner.endsWith(" ") ? " " : "";
        const insertText = trimmedInner
          ? `${leadingSpace}${trimmedInner}, ${newNamedTokens.join(", ")}${trailingSpace}`
          : ` ${newNamedTokens.join(", ")} `;
        const start = positionAt(index, existing.namedStart + 1);
        const end = positionAt(index, existing.namedEnd);
        return {
          edit: { startLine: start.line, startColumn: start.column, endLine: end.line, endColumn: end.column, text: insertText, isUpdate: true },
          isNewLine: false,
        };
      }

      // Rebuild clause to combine default + named cleanly.
      const defaultPart = needDefault?.symbol ?? existing.defaultIdent;
      const mergedNamed = [
        ...existing.namedItems,
        ...newNamedTokens,
      ];
      const parts: string[] = [];
      if (defaultPart) parts.push(defaultPart);
      if (mergedNamed.length) parts.push(`{ ${mergedNamed.join(", ")} }`);
      const typePrefix = existing.isTypeOnly ? "type " : "";
      const replacement = `import ${typePrefix}${parts.join(", ")} from ${quote}${specifier}${quote}${semi}`;
      const start = positionAt(index, existing.fullStart);
      const end = positionAt(index, existing.fullEnd);
      return {
        edit: { startLine: start.line, startColumn: start.column, endLine: end.line, endColumn: end.column, text: replacement, isUpdate: true },
        isNewLine: false,
      };
    }
  }

  // Build new import statement(s).
  const allTypeOnly = tsMode && items.every((item) => item.typeOnly);
  const namedStrings = wantNamed.map((item) => `${tsMode && item.typeOnly && !allTypeOnly ? "type " : ""}${item.symbol}`);
  const defaultSym = wantDefaults[0]?.symbol;
  const clauses: string[] = [];
  if (defaultSym) clauses.push(defaultSym);
  if (namedStrings.length) clauses.push(`{ ${namedStrings.join(", ")} }`);
  if (!clauses.length) return { edit: null, isNewLine: false };

  const lineText = `import ${allTypeOnly ? "type " : ""}${clauses.join(", ")} from ${quote}${specifier}${quote}${semi}`;
  const insertLine = findJsTsInsertLine(index.lines);
  return {
    edit: {
      startLine: insertLine,
      startColumn: 1,
      endLine: insertLine,
      endColumn: 1,
      text: `${lineText}${index.eol}`,
      isUpdate: false,
    },
    isNewLine: true,
  };
}

function findSimpleInsertLine(lines: string[], isImportLine: (trimmed: string) => boolean, isPreambleLine: (trimmed: string) => boolean): number {
  let i = 0;
  let afterPreamble = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i++;
      continue;
    }
    if (isPreambleLine(trimmed)) {
      i++;
      afterPreamble = i;
      continue;
    }
    break;
  }
  let lastImport = -1;
  for (let k = i; k < lines.length; k++) {
    const trimmed = lines[k].trim();
    if (!trimmed) continue;
    if (isImportLine(trimmed)) {
      lastImport = k;
      continue;
    }
    break;
  }
  return lastImport >= 0 ? lastImport + 2 : afterPreamble + 1;
}

function planPythonBatchForSpecifier(
  fileText: string,
  index: LineIndex,
  specifier: string,
  items: PlannedImport[],
): { edit: TextEditPlan | null; isNewLine: boolean } {
  const escaped = escapeRegExp(specifier);
  const existing = new RegExp(`^[ \\t]*from\\s+${escaped}\\s+import\\s+([^\\r\\n#]+)`, "m").exec(fileText);
  if (existing) {
    const existingList = existing[1]
      .replace(/[()]/g, "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const missing = items.filter((item) => !existingList.some((entry) => entry === item.symbol || entry.endsWith(` as ${item.symbol}`)));
    if (!missing.length) return { edit: null, isNewLine: false };
    const startOffset = existing.index + existing[0].indexOf(existing[1]);
    const endOffset = startOffset + existing[1].length;
    const start = positionAt(index, startOffset);
    const end = positionAt(index, endOffset);
    const nextList = [...existingList, ...missing.map((m) => m.symbol)].join(", ");
    return {
      edit: { startLine: start.line, startColumn: start.column, endLine: end.line, endColumn: end.column, text: nextList, isUpdate: true },
      isNewLine: false,
    };
  }
  const insertLine = findSimpleInsertLine(
    index.lines,
    (t) => t.startsWith("import ") || t.startsWith("from "),
    (t) => t.startsWith("#") || t.startsWith('"""') || t.startsWith("'''"),
  );
  const names = items.map((m) => m.symbol).join(", ");
  return {
    edit: { startLine: insertLine, startColumn: 1, endLine: insertLine, endColumn: 1, text: `from ${specifier} import ${names}${index.eol}`, isUpdate: false },
    isNewLine: true,
  };
}

function planLineBasedImport(
  languageId: string,
  fileText: string,
  index: LineIndex,
  specifier: string,
): TextEditPlan | null {
  let statement = "";
  let insertLine = 1;

  if (languageId === "rust") {
    statement = `use ${specifier};`;
    if (fileText.includes(statement)) return null;
    insertLine = findSimpleInsertLine(
      index.lines,
      (t) => t.startsWith("use ") || t.startsWith("pub use "),
      (t) => t.startsWith("//") || t.startsWith("#!["),
    );
  } else if (languageId === "go") {
    if (new RegExp(`["']${escapeRegExp(specifier)}["']`).test(fileText)) return null;
    const block = /^[ \t]*import\s*\(([\s\S]*?)\)/m.exec(fileText);
    if (block) {
      const closeOffset = block.index + block[0].lastIndexOf(")");
      const pos = positionAt(index, closeOffset);
      return {
        startLine: pos.line,
        startColumn: pos.column,
        endLine: pos.line,
        endColumn: pos.column,
        text: `\t"${specifier}"${index.eol}`,
        isUpdate: true,
      };
    }
    statement = `import "${specifier}"`;
    insertLine = findSimpleInsertLine(
      index.lines,
      (t) => t.startsWith("import "),
      (t) => t.startsWith("//") || t.startsWith("package "),
    );
  } else if (languageId === "java" || languageId === "kotlin") {
    const semi = languageId === "java" ? ";" : "";
    statement = `import ${specifier}${semi}`;
    if (fileText.includes(statement)) return null;
    insertLine = findSimpleInsertLine(
      index.lines,
      (t) => t.startsWith("import "),
      (t) => t.startsWith("//") || t.startsWith("/*") || t.startsWith("*") || t.startsWith("package "),
    );
  } else if (languageId === "csharp") {
    statement = `using ${specifier};`;
    if (fileText.includes(statement)) return null;
    insertLine = findSimpleInsertLine(
      index.lines,
      (t) => t.startsWith("using ") || t.startsWith("global using "),
      (t) => t.startsWith("//") || t.startsWith("#"),
    );
  } else if (languageId === "c" || languageId === "cpp") {
    statement = `#include "${specifier}"`;
    if (fileText.includes(statement)) return null;
    insertLine = findSimpleInsertLine(
      index.lines,
      (t) => t.startsWith("#include "),
      (t) => t.startsWith("//") || t.startsWith("/*") || t.startsWith("*") || t.startsWith("#pragma once"),
    );
  } else if (languageId === "php") {
    statement = `use ${specifier};`;
    if (fileText.includes(statement)) return null;
    insertLine = findSimpleInsertLine(
      index.lines,
      (t) => t.startsWith("use "),
      (t) => t.startsWith("<?php") || t.startsWith("//") || t.startsWith("namespace "),
    );
  } else {
    return null;
  }

  return {
    startLine: insertLine,
    startColumn: 1,
    endLine: insertLine,
    endColumn: 1,
    text: `${statement}${index.eol}`,
    isUpdate: false,
  };
}

export function planImportEdit(languageId: string, fileText: string, item: PlannedImport): TextEditPlan | null {
  const edits = planBatchImportEdits(languageId, fileText, [item]);
  return edits[0] ?? null;
}

export function planBatchImportEdits(languageId: string, fileText: string, items: PlannedImport[]): TextEditPlan[] {
  if (!items.length) return [];
  const deduped: PlannedImport[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const key = `${item.symbol}\0${item.specifier}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }

  const index = buildLineIndex(fileText);

  if (isJsTsLanguage(languageId) || languageId === "python") {
    const bySpecifier = new Map<string, PlannedImport[]>();
    for (const item of deduped) {
      const list = bySpecifier.get(item.specifier) ?? [];
      list.push(item);
      bySpecifier.set(item.specifier, list);
    }

    const updates: TextEditPlan[] = [];
    const newLines: TextEditPlan[] = [];
    for (const [specifier, group] of bySpecifier) {
      const { edit, isNewLine } = isJsTsLanguage(languageId)
        ? planJsTsBatchForSpecifier(languageId, fileText, index, specifier, group)
        : planPythonBatchForSpecifier(fileText, index, specifier, group);
      if (!edit) continue;
      if (isNewLine) newLines.push(edit);
      else updates.push(edit);
    }

    if (newLines.length > 1) {
      const first = newLines[0];
      const combined: TextEditPlan = {
        ...first,
        text: newLines.map((e) => e.text).join(""),
      };
      return [...updates, combined];
    }
    return [...updates, ...newLines];
  }

  const updates: TextEditPlan[] = [];
  const newLines: TextEditPlan[] = [];
  const seenSpecifiers = new Set<string>();
  for (const item of deduped) {
    if (seenSpecifiers.has(item.specifier)) continue;
    seenSpecifiers.add(item.specifier);
    const edit = planLineBasedImport(languageId, fileText, index, item.specifier);
    if (!edit) continue;
    if (edit.isUpdate) updates.push(edit);
    else newLines.push(edit);
  }

  if (newLines.length > 1) {
    return [
      ...updates,
      {
        ...newLines[0],
        text: newLines.map((e) => e.text).join(""),
      },
    ];
  }
  return [...updates, ...newLines];
}
