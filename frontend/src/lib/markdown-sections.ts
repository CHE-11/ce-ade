import type { ExtraProps } from "react-markdown";

type Element = NonNullable<ExtraProps["node"]>;
type Children = Element["children"];

function headingText(node: Element): string {
  return node.children.map(child => {
    if (child.type === "text") return child.value;
    if (child.type === "element" && child.tagName === "img") return String(child.properties.alt ?? "");
    return child.type === "element" ? headingText(child) : "";
  }).join("");
}

export function outlineHeadings(tree: Pick<Element, "children">, min = 1, max = 6) {
  const headings = tree.children.filter((node): node is Element =>
    node.type === "element" && !!node.position && /^h[1-6]$/.test(node.tagName)
    && Number(node.tagName[1]) >= min && Number(node.tagName[1]) <= max);
  const base = headings.reduce((min, node) => Math.min(min, Number(node.tagName[1])), 6);
  return headings.map(node => ({
    node, line: node.position!.start.line, depth: Number(node.tagName[1]) - base,
    text: headingText(node).trim() || "Untitled heading",
  }));
}

// Keep the same document-level headings and source positions as the preview.
export function markdownOutline() {
  return (tree: Pick<Element, "children">) => {
    tree.children = outlineHeadings(tree).map(({ line, depth, text }) => ({
      type: "element",
      tagName: "li",
      properties: { "data-line": line, "data-depth": depth },
      children: [{ type: "text", value: text }],
    }));
  };
}

// Keep each text run's source position so identical words, links and inline
// formatting can be selected without searching the entire document.
function markText(node: Element) {
  if (node.tagName === "code" || node.tagName === "pre") return;
  node.children = node.children.map(child => {
    if (child.type === "element") markText(child);
    if (child.type !== "text" || child.position?.start.offset == null) return child;
    return {
      type: "element",
      tagName: "span",
      properties: { "data-md-text": child.position.start.offset },
      children: [child],
    };
  });
}

// Run after sanitizing. Only document-level headings start sections, never
// headings inside a quote, a list item or a fenced code block.
export function markdownSections() {
  return (tree: Pick<Element, "children">) => {
    const result: Children = [];
    const stack = [{ level: 0, children: result }];
    for (const node of tree.children) {
      if (node.type === "element" && node.position) {
        const line = node.position.start.line;
        node.properties["data-md-start"] = line;
        node.properties["data-md-end"] = node.position.end.line;
        markText(node);
        if (/^h[1-6]$/.test(node.tagName)) {
          const level = Number(node.tagName[1]);
          while (stack[stack.length - 1].level >= level) stack.pop();
          const children: Children = [node];
          stack[stack.length - 1].children.push({
            type: "element",
            tagName: "section",
            properties: { "data-md-section": line, "data-md-title": headingText(node) },
            children,
          });
          stack.push({ level, children });
          continue;
        }
      }
      stack[stack.length - 1].children.push(node);
    }
    // Live Preview renders the source before and after the active block
    // separately. The final section in the first fragment can continue.
    const last = stack.at(-1);
    if (last?.level) {
      const section = stack[stack.length - 2].children.at(-1);
      if (section?.type === "element") section.properties["data-md-trailing"] = true;
    }
    tree.children = result;
  };
}

// The textarea edits a contiguous range. A fold follows its heading when
// lines are inserted or removed earlier in the document.
export function moveFolds(folded: ReadonlySet<number>, first: number, last: number, delta: number) {
  const next = new Set<number>();
  for (const line of folded) {
    if (line < first) next.add(line);
    if (line > last) next.add(line + delta);
  }
  return next;
}
