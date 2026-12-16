import ts from "typescript";

function importAt(source: ts.SourceFile, offset: number) {
  let name: string | undefined;
  function visit(node: ts.Node) {
    if (offset < node.getStart(source) || offset > node.end) return;
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      name = ts.isPropertyAccessExpression(parent) && parent.name === node ? parent.expression.getText(source) : node.text;
    } else ts.forEachChild(node, visit);
  }
  visit(source);
  if (!name) return;
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const clause = node.importClause;
    const bindings = clause?.namedBindings;
    if (clause?.name?.text === name || (bindings && (ts.isNamespaceImport(bindings)
      ? bindings.name.text === name
      : bindings.elements.some(item => item.name.text === name || (item.propertyName?.text === name && offset <= item.end && offset >= item.pos))))) {
      return node.moduleSpecifier.text;
    }
  }
}

/** Resolve only the selected import and its re-exports. The host never reads outside the project index. */
export async function importedDefinition(from: string, text: string, offset: number,
  list: () => Promise<string[]>, read: (path: string) => Promise<string | undefined>) {
  const source = ts.createSourceFile("/" + from, text, ts.ScriptTarget.Latest, true);
  const specifier = importAt(source, offset);
  if (!specifier) return;
  const files = new Set((await list()).map(path => "/" + path));
  const options: ts.CompilerOptions = {
    moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext,
    allowJs: true, jsx: ts.JsxEmit.Preserve, noLib: true, types: [],
  };
  const config = [...files].filter(path => /\/[tj]sconfig\.json$/.test(path) &&
    source.fileName.startsWith(path.slice(0, path.lastIndexOf("/") + 1))).sort((a, b) => b.length - a.length)[0];
  if (config) {
    const json = await read(config.slice(1));
    const settings = json && ts.parseConfigFileTextToJson(config, json).config?.compilerOptions;
    if (settings?.paths || settings?.baseUrl) {
      options.paths = settings.paths;
      options.baseUrl = config.slice(0, config.lastIndexOf("/") + 1) + (settings.baseUrl ?? ".");
    }
  }
  const sources = new Map([[source.fileName, text]]);
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => options,
    getScriptFileNames: () => [...sources.keys()],
    getScriptVersion: () => "1",
    getScriptSnapshot: path => sources.has(path) ? ts.ScriptSnapshot.fromString(sources.get(path)!) : undefined,
    getCurrentDirectory: () => "/",
    getDefaultLibFileName: () => "",
    fileExists: path => files.has(path),
    readFile: path => sources.get(path),
  };
  const pending = [{ name: specifier, parent: source.fileName }];
  // Bound work for large barrel files and cyclic re-exports.
  while (pending.length && sources.size < 24) {
    const { name, parent } = pending.shift()!;
    const path = ts.resolveModuleName(name, parent, options, host).resolvedModule?.resolvedFileName;
    if (!path || !files.has(path) || sources.has(path)) continue;
    const body = await read(path.slice(1));
    if (body === undefined) continue;
    sources.set(path, body);
    const module = ts.createSourceFile(path, body, ts.ScriptTarget.Latest);
    for (const node of module.statements) {
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        pending.push({ name: node.moduleSpecifier.text, parent: path });
      }
    }
  }
  if (sources.size === 1) return;
  const service = ts.createLanguageService(host);
  try {
    const target = service.getDefinitionAtPosition(source.fileName, offset)
      ?.find(def => def.fileName !== source.fileName && sources.has(def.fileName));
    if (target) return { path: target.fileName.slice(1), span: target.textSpan };
  } finally {
    service.dispose();
  }
}
