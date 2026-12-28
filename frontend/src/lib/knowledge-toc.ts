import type { ExtraProps } from "react-markdown";
import { parseYamlSubset } from "./knowledge-wiki";
import { outlineHeadings } from "./markdown-sections";

type Element = NonNullable<ExtraProps["node"]>;

export function noteToc(yaml: string) {
  const data = parseYamlSubset(yaml);
  if (data.toc !== true && !Object.keys(data).some(key => key.startsWith("toc."))) return null;
  const title = typeof data["toc.title"] === "string" ? data["toc.title"].trim() : "## Table of Contents";
  const heading = /^(#{1,6})\s+(.+)$/.exec(title);
  function depth(key: string, fallback: number) {
    const value = Number(data[key]);
    return Number.isInteger(value) && value >= 1 && value <= 6 ? value : fallback;
  }
  return {
    title: heading?.[2] ?? title,
    level: heading?.[1].length ?? 2,
    numbered: data["toc.style"] === "numbered" || data["toc.style"] === "ordered",
    min: depth("toc.min_depth", 1),
    max: depth("toc.max_depth", 6),
  };
}

// Run after sanitization and before section folding. Generated nodes have no
// source positions, so the editor never treats the list as an editable block.
export function knowledgeToc(options: { id: string; toc: NonNullable<ReturnType<typeof noteToc>>; outlineOnly?: boolean }) {
  const { id, toc, outlineOnly } = options;
  return (tree: Pick<Element, "children">) => {
    const headings = outlineHeadings(tree, toc.min, toc.max);
    if (outlineOnly) tree.children = [];
    if (!headings.length) return;

    const list: Element = { type: "element", tagName: toc.numbered ? "ol" : "ul", properties: {}, children: [] };
    for (const { node, line, depth, text } of headings) {
      const target = id + "-heading-" + line;
      node.properties.id = target;
      node.properties.tabIndex = -1;
      list.children.push({
        type: "element", tagName: "li", properties: { style: "margin-inline-start:" + depth * 1.25 + "em" },
        children: [{
          type: "element", tagName: "a", properties: { href: "#" + target, "data-toc-target": target },
          children: [{ type: "text", value: text }],
        }],
      });
    }
    const children: Element[] = [];
    if (toc.title) children.push({
      type: "element", tagName: "h" + toc.level, properties: { "data-toc-title": true },
      children: [{ type: "text", value: toc.title }],
    });
    tree.children.unshift({
      type: "element", tagName: "nav",
      properties: { id: id + "-toc", ariaLabel: toc.title || "Table of Contents", className: ["mb-4", "wrap-anywhere"] },
      children: [...children, list],
    });
  };
}

export function revealTocHeading(find: () => HTMLElement | null, expand: (lines: number[]) => void) {
  let heading = find();
  if (!heading) return;
  const hidden = [];
  for (let parent = heading.parentElement; parent; parent = parent.parentElement) {
    if (parent.hidden && parent.dataset.mdBody) hidden.push(Number(parent.dataset.mdBody));
  }
  if (hidden.length) {
    expand(hidden);
    // Expanding the sections can remount the Markdown heading.
    heading = find();
  }
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: "start" });
}
