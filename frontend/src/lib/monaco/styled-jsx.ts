import { parser } from "@lezer/javascript";

const jsx = parser.configure({ dialect: "jsx" });
const tsx = parser.configure({ dialect: "ts jsx" });
const ts = parser.configure({ dialect: "ts" });

type Span = { from: number; to: number };

export function styledJsx(source: string, path: string) {
  if (!/(?:<style\b|\bcss\b)/.test(source) || !source.includes("`")) return;
  const parser = /\.tsx$/i.test(path) ? tsx : /\.[cm]?ts$/i.test(path) ? ts : jsx;
  const spans: Span[] = [];
  const chunks: string[] = [];
  let offset = 0;

  // Preserve UTF-16 offsets and line endings so all service ranges map directly to Monaco.
  function mask(end: number, placeholder = " ") {
    chunks.push(source.slice(offset, end).replace(/[^\r\n]/g, placeholder));
    offset = end;
  }

  parser.parse(source).iterate({
    enter(ref) {
      if (ref.name !== "TemplateString") return;
      const template = ref.node;
      const parent = template.parent;
      if (parent?.name === "TaggedTemplateExpression") {
        if (!/^css(?:\.(?:global|resolve))?$/.test(source.slice(parent.from, ref.from).trim())) return;
      } else {
        const open = parent?.parent?.firstChild;
        if (parent?.name !== "JSXEscape" || open?.name !== "JSXOpenTag" ||
            !/^<style\s/.test(source.slice(open.from, open.to)) ||
            !open.getChildren("JSXAttribute").some(attr => /^jsx(?:\s*=|$)/.test(source.slice(attr.from, attr.to)))) return;
      }

      const end = ref.to - Number(ref.to > ref.from + 1 && source[ref.to - 1] === "`");
      mask(ref.from + 1);
      function include(to: number) {
        spans.push({ from: offset, to });
        chunks.push(source.slice(offset, to));
        offset = to;
      }
      for (const expr of template.getChildren("Interpolation")) {
        include(expr.from);
        const unit = /^(?:%|[a-zA-Z]+)/.exec(source.slice(expr.to, end))?.[0] ?? "";
        mask(expr.to + unit.length, "x");
      }
      include(end);
      return false;
    },
  });
  if (!spans.length) return;
  mask(source.length);
  return {
    text: chunks.join(""),
    contains: (start: number, end = start) => spans.some(span => start >= span.from && end <= span.to),
  };
}
