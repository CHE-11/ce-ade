import { parser } from "@lezer/javascript";

const jsx = parser.configure({ dialect: "jsx" });
const tsx = parser.configure({ dialect: "ts jsx" });

type Span = { from: number; to: number };
type Edit = Span & { text: string };

/** Return delimiter edits, or defer to Monaco for ordinary code. */
export function jsxCommentEdits(source: string, path: string, selections: Span[]): Edit[] | undefined {
  const tree = (/\.tsx$/i.test(path) ? tsx : jsx).parse(source);

  // At a boundary between children, resolve() gives their parent. Inside
  // text we can also split a child, but never split a tag or JS expression.
  function container(at: number) {
    let node = tree.resolve(at);
    if (node.name === "JSXText" && node.parent) node = node.parent;
    if (node.name === "JSXElement" && node.firstChild && node.lastChild?.name === "JSXCloseTag" &&
        node.firstChild.to <= at && at <= node.lastChild.from) return node.from;
  }

  function toggle({ from, to }: Span): Edit[] | undefined {
    // A caret anywhere in a multi-line JSX comment should unwrap the whole block.
    const comment = tree.resolve(source.startsWith("{/*", from) ? from + 1 : from, 1);
    if (comment.name === "BlockComment" && comment.parent?.parent?.name === "JSXElement" &&
        source[comment.from - 1] === "{" && source[comment.to] === "}" && to <= comment.to + 1) {
      const start = comment.from - 1;
      const end = comment.to + 1;
      const padding = source[start + 3] === " " && source[end - 4] === " " && end - start >= 8 ? 4 : 3;
      return [{ from: start, to: start + padding, text: "" }, { from: end - padding, to: end, text: "" }];
    }
    const parent = container(from);
    if (parent === undefined || container(to) !== parent) return;
    if (source.slice(from, to).includes("*/")) return [];
    if (from === to) return [{ from, to, text: "{/*  */}" }];
    return [{ from, to: from, text: "{/* " }, { from: to, to, text: " */}" }];
  }

  const edits: Edit[] = [];
  for (const { from, to } of selections) {
    // Like Toggle Line Comment, exclude a trailing selection at column one.
    const start = from === 0 ? 0 : source.lastIndexOf("\n", from - 1) + 1;
    const newline = source.indexOf("\n", to > from && source[to - 1] === "\n" ? to - 1 : to);
    const line = source.slice(start, newline < 0 ? source.length : newline);
    const left = start + line.length - line.trimStart().length;
    const right = start + line.trimEnd().length;
    let result = toggle(left <= right ? { from: left, to: right } : { from, to: from });
    if (!result && from !== to) result = toggle({ from, to });
    if (!result && from === to) {
      // On a standalone opening or closing line, keep the matching JSX intact.
      for (let node = tree.resolve(left, 1).parent; node; node = node.parent) {
        if (node.parent?.name !== "JSXElement") continue;
        if (node.from === left || node.to === right) result = toggle(node);
        break;
      }
    }
    if (!result) return;
    if (result.length && !edits.some(edit => edit.from === result[0].from)) edits.push(...result);
  }
  return edits;
}
