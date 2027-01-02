import type { ExtraProps } from "react-markdown";

type Element = NonNullable<ExtraProps["node"]>;
type Children = Element["children"];

// GFM parses _folder_ in [[_folder_/note.md]] and ![[_folder_/image.png]]
// as emphasis. Restore the delimiters without shifting Live Preview offsets.
function preserveWikiPaths(tree: Pick<Element, "children">, source: string) {
  const links = source.matchAll(/\[\[[^\[\]\r\n]+\]\]/g);
  let link = links.next().value;
  function visit(children: Children) {
    for (const [index, child] of children.entries()) {
      if (!link) return;
      if (child.type !== "element") continue;
      const { position, tagName } = child;
      const start = position?.start.offset;
      const end = position?.end.offset;
      if ((tagName === "em" || tagName === "strong") && start != null && end != null) {
        while (link && link.index + link[0].length <= start) link = links.next().value;
        if (link && link.index <= start && end <= link.index + link[0].length && /[_*]/.test(source[start])) {
          children[index] = { type: "text", value: source.slice(start, end), position };
          continue;
        }
      }
      visit(child.children);
    }
  }
  if (link) visit(tree.children);
}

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
  return (tree: Pick<Element, "children">, file: unknown) => {
    preserveWikiPaths(tree, String(file));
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
function markText(node: Element, lineStart: number) {
  if (node.tagName === "code" || node.tagName === "pre") return;
  node.children = node.children.map(child => {
    if (child.type === "element") markText(child, lineStart);
    if (child.type !== "text" || child.position?.start.offset == null) return child;
    return {
      type: "element",
      tagName: "span",
      properties: {
        "data-md-text": child.position.start.offset - lineStart,
        // Preserve soft returns only in source text, not layout whitespace after <br> or between blocks.
        className: child.value.includes("\n") ? ["whitespace-pre-line"] : undefined,
      },
      children: [child],
    };
  });
}

export type EditingBlock = { first: number; last: number; delta: number };

export function canEditInPlace(tag: string) {
  return /^(p|h[1-6]|li|blockquote|pre)$/i.test(tag);
}

// Run after sanitizing. Only document-level headings start sections, never
// headings inside a quote, a list item or a fenced code block.
export function markdownSections(edit?: EditingBlock) {
  return (tree: Pick<Element, "children">, file: unknown) => {
    preserveWikiPaths(tree, String(file));
    const result: Children = [];
    const stack = [{ level: 0, children: result }];
    const lineOf = (line: number) => edit && line > edit.last ? line + edit.delta : line;
    let placed = false;
    function markBlock(node: Element) {
      if (!node.position) return;
      const { start, end } = node.position;
      // Keep the original element, its list marker, margins and section controls.
      // Only this generated slot can host the live field, never user-supplied HTML.
      if (edit && !placed && start.line === edit.first && end.line === edit.last && canEditInPlace(node.tagName)) {
        placed = true;
        node.children = [{ type: "element", tagName: "slot", properties: { "data-md-editor": true }, children: [] }];
        return;
      }
      node.properties["data-md-start"] = lineOf(start.line);
      node.properties["data-md-end"] = lineOf(end.line);
      // Relative offsets stay valid when typing changes the preceding block's length.
      markText(node, (start.offset ?? 0) - start.column + 1);
    }
    for (const node of tree.children) {
      if (node.type === "element" && node.position) {
        const line = lineOf(node.position.start.line);
        const heading = /^h[1-6]$/.test(node.tagName);
        const title = heading ? headingText(node) : "";
        const items = node.tagName === "ol" || node.tagName === "ul"
          ? node.children.filter((child): child is Element => child.type === "element" && child.tagName === "li" && !!child.position)
          : [];
        if (items.length) items.forEach(markBlock);
        else markBlock(node);
        if (heading) {
          const level = Number(node.tagName[1]);
          while (stack[stack.length - 1].level >= level) stack.pop();
          const children: Children = [node];
          stack[stack.length - 1].children.push({
            type: "element",
            tagName: "section",
            properties: { "data-md-section": line, "data-md-title": title },
            children,
          });
          stack.push({ level, children });
          continue;
        }
      }
      stack[stack.length - 1].children.push(node);
    }
    // A range spanning blocks can split a section across two fragments.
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
