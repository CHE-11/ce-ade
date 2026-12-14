import ts from "typescript";
import { relativeImport } from "./import-path";
import type { ImportUpdate, MoveSources } from "./workbench-client";

export type MoveRequest = MoveSources & { from: string; to: string };

function moduleLiteral(node: ts.Node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (!ts.isCallExpression(node)) return;
  const callee = node.expression;
  if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")) {
    return node.arguments[0];
  }
}

const sourceExtension = /(?:\.d)?\.[cm]?[jt]sx?$/;

/** Keep index shorthand, emitted JS extensions, and extensionless imports when possible. */
function moduleName(target: string, original: string) {
  if (!sourceExtension.test(target)) return target;
  const emitted = original.match(/\.[cm]?jsx?$/)?.[0];
  if (emitted) return target.replace(sourceExtension, emitted);
  if (sourceExtension.test(original)) return target;
  const stem = target.replace(sourceExtension, "");
  if (stem.endsWith("/index") && !original.endsWith("/index")) return stem.slice(0, -6);
  return stem;
}

function assetPath(path: string, name: string) {
  const parts = path.split("/").slice(0, -1);
  for (const part of name.split("/")) {
    if (part === "..") {
      if (!parts.length) return "";
      parts.pop();
    } else if (part && part !== ".") {
      parts.push(part);
    }
  }
  return "/" + parts.join("/");
}

/** Resolve against the tree before the move, then relocate both ends of each reference. */
export function planImportUpdates({ files, sources, from, to }: MoveRequest): ImportUpdate[] {
  const moved = (path: string) => path === from || path.startsWith(from + "/") ? to + path.slice(from.length) : path;
  const paths = new Set(files.map((file) => "/" + file));
  const host: ts.ModuleResolutionHost = { fileExists: (file) => paths.has(file), readFile: () => undefined };
  const newPaths = new Set(files.map((file) => "/" + moved(file)));
  const nextHost: ts.ModuleResolutionHost = { ...host, fileExists: (file) => newPaths.has(file) };
  const configs = new Map<string, ts.CompilerOptions>();
  for (const [path, text] of sources) {
    if (!/(^|\/)[tj]sconfig\.json$/.test(path)) continue;
    const dir = path.slice(0, path.lastIndexOf("/") + 1);
    const options = ts.parseConfigFileTextToJson(path, text).config?.compilerOptions;
    if (options?.paths) configs.set(dir, { paths: options.paths, baseUrl: "/" + dir + (options.baseUrl ?? ".") });
  }
  const roots = [...configs.keys()].sort((a, b) => b.length - a.length);
  const updates: ImportUpdate[] = [];
  for (const [path, before] of sources) {
    if (!sourceExtension.test(path)) continue;
    const next = moved(path);
    const root = roots.find((dir) => path.startsWith(dir));
    const options = {
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowJs: true,
      resolveJsonModule: true,
      ...configs.get(root ?? ""),
    };
    const source = ts.createSourceFile(path, before, ts.ScriptTarget.Latest);
    const edits: { start: number; end: number; text: string }[] = [];
    function visit(node: ts.Node) {
      const literal = moduleLiteral(node);
      if (literal && ts.isStringLiteralLike(literal)) {
        const specifier = literal.text;
        const name = specifier.replace(/[?#].*$/, "");
        const relative = /^\.{1,2}(\/|$)/.test(name);
        if (!relative && !options.paths) return;
        if (!name) return;
        const resolved = ts.resolveModuleName(name, "/" + path, options, host).resolvedModule;
        // Assets and worker URLs can resolve directly even without a declaration file.
        const target = resolved?.resolvedFileName ?? (relative ? assetPath(path, name) : "");
        if (!paths.has(target)) return;
        const oldTarget = target.slice(1);
        const newTarget = moved(oldTarget);
        if (newTarget === oldTarget && (next === path || !relative)) return;
        if (newTarget !== oldTarget && next !== path && relative) return;
        let newName = relativeImport(next, moduleName(newTarget, name));
        if (resolved) {
          const resolvesToTarget = (candidate: string) =>
            ts.resolveModuleName(candidate, "/" + next, options, nextHost).resolvedModule?.resolvedFileName === "/" + newTarget;
          if (resolvesToTarget(name)) return;
          if (!resolvesToTarget(newName)) {
            // A sibling module may shadow a directory index after the move.
            const explicit = relativeImport(next, newTarget.replace(sourceExtension, ""));
            newName = resolvesToTarget(explicit) ? explicit : relativeImport(next, newTarget);
          }
        }
        const replacement = newName + specifier.slice(name.length);
        if (replacement === specifier) return;
        const quote = before[literal.getStart(source)];
        const escaped = replacement.replaceAll(quote, "\\" + quote);
        const text = quote === "`" ? escaped.replaceAll("${", "\\${") : escaped;
        edits.push({ start: literal.getStart(source) + 1, end: literal.end - 1, text });
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (!edits.length) continue;
    let after = before;
    for (const edit of edits.reverse()) {
      after = after.slice(0, edit.start) + edit.text + after.slice(edit.end);
    }
    updates.push({ path, before, after });
  }
  return updates;
}
