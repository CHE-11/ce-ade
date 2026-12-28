import { compileSync, createProcessor } from "@mdx-js/mdx";
import { transform } from "sucrase";

export type ComponentSources = ReadonlyMap<string, string>;
type Tag = { name: string; source: string; imports: string[] };
type Node = { type: string; name?: string | null; children?: Node[]; position?: { start: { offset?: number }; end: { offset?: number } } };

const parser = createProcessor();
const importLine = /^import\s+([A-Z]\w*)\s+from\s+["']([^"'\n]+)["'];?[ \t]*$/gm;

export function componentFile(specifier: string, files: ComponentSources) {
  const local = specifier.replace(/^(?:(?:\.\.\/)*|\.\/|@\/|\/)(?:\.ce-ade-vault\/)?components\//, "").replace(/^\.\//, "");
  if (!/^[A-Z]\w*(?:\.(?:mdx|jsx|tsx))?$/.test(local)) throw new Error("Unsupported component import: " + specifier);
  for (const path of [local, local + ".mdx", local + ".tsx", local + ".jsx"]) {
    if (files.has(path)) return path;
  }
  throw new Error("Missing " + local + " in .ce-ade-vault/components");
}

// Parse JSX boundaries with MDX, preserving fenced examples and source line numbers.
// Live Preview may render just the suffix of a note, so imports come from the full draft.
export function componentTags(source: string, draft: string) {
  const imports = new Map<string, string>();
  const clean = (text: string) => {
    let fence = "";
    return text.split("\n").map(line => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = "";
        return line;
      }
      if (fence) return line;
      return line.replace(importLine, (statement, name) => {
        imports.set(name, statement);
        return "";
      });
    }).join("\n");
  };
  if (source !== draft) clean(draft);
  const body = clean(source);
  const tags: Tag[] = [];
  const edits: { start: number; end: number; text: string }[] = [];
  function visit(node: Node) {
    if ((node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") && node.name && /^[A-Z]\w*$/.test(node.name)) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start == null || end == null) return;
      const code = body.slice(start, end);
      const used = new Set(Array.from(code.matchAll(/<([A-Z]\w*)\b/g), match => match[1]));
      const index = tags.length;
      tags.push({ name: node.name, source: code, imports: Array.from(used).flatMap(name => imports.get(name) ?? []) });
      // Blank lines split Markdown paragraphs. Encoded spaces inside the marker
      // keep its source lines together until React replaces the entire span.
      const padding = "&#32;\n".repeat(code.split("\n").length - 1);
      edits.push({ start, end, text: '<span data-vault-component="' + index + '">' + padding + '</span>' });
      return;
    }
    node.children?.forEach(visit);
  }
  if (/<[A-Z]/.test(body)) visit(parser.parse(body));
  let markdown = body;
  for (const edit of edits.reverse()) markdown = markdown.slice(0, edit.start) + edit.text + markdown.slice(edit.end);
  return { markdown, tags };
}

export function compileComponent(tag: Tag, files: ComponentSources) {
  const names: Record<string, string> = Object.create(null);
  const modules: Record<string, string> = Object.create(null);
  function include(specifier: string) {
    const path = componentFile(specifier, files);
    names[specifier] = path;
    if (!modules[path]) compile(path, files.get(path)!);
  }
  function compile(path: string, source: string) {
    const mdx = path === "entry" || path.endsWith(".mdx");
    const code = mdx ? String(compileSync(source, { format: "mdx", development: false })) : source;
    modules[path] = transform(code, {
      transforms: ["imports", "jsx", "typescript"],
      jsxRuntime: "automatic", production: true,
    }).code;
    for (const match of modules[path].matchAll(/\brequire\(["']([^"']+)["']\)/g)) {
      if (match[1] !== "react" && match[1] !== "react/jsx-runtime") include(match[1]);
    }
  }
  const explicit = new Set(tag.imports.map(line => line.split(/\s+/)[1]));
  for (const match of tag.source.matchAll(/<([A-Z]\w*)\b/g)) {
    if (!explicit.has(match[1])) include(match[1]);
  }
  compile("entry", [...tag.imports, "", tag.source].join("\n"));
  return { names, modules };
}
