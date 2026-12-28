import { defaultUrlTransform } from "react-markdown";
import { extractWikiLinks, wikiHref } from "./knowledge-wiki";
import { mediaInfo } from "./media-types";

type Point = { line: number; column: number; offset?: number };

type MdNode = {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  position?: { start: Point; end: Point };
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, string> };
};

export function knowledgeUrlTransform(url: string) {
  return url.startsWith("knowledge-wiki:") ? url : defaultUrlTransform(url);
}

const TAG = /(^|[^\p{L}\p{N}_/-])#([\p{L}\p{N}_/-]+)/gu;

function splitTags(value: string): MdNode[] {
  const nodes: MdNode[] = [];
  let cursor = 0;
  TAG.lastIndex = 0;
  for (const match of value.matchAll(TAG)) {
    const start = (match.index ?? 0) + match[1].length;
    if (start > cursor) nodes.push({ type: "text", value: value.slice(cursor, start) });
    nodes.push({
      type: "wikiTag",
      data: { hName: "span", hProperties: { "data-wiki-tag": match[2] } },
      children: [{ type: "text", value: "#" + match[2] }],
    });
    cursor = start + match[2].length + 1;
  }
  if (cursor < value.length) nodes.push({ type: "text", value: value.slice(cursor) });
  return nodes.length ? nodes : [{ type: "text", value }];
}

function splitText(value: string, position: MdNode["position"], source: string): MdNode[] {
  const links = extractWikiLinks(value);
  if (!links.length) return splitTags(value);
  const nodes: MdNode[] = [];
  let cursor = 0;
  let searchFrom = position?.start.offset ?? 0;
  for (const link of links) {
    if (link.start > cursor) {
      const gap = value.slice(cursor, link.start);
      if (nodes.at(-1)?.type === "link" && !link.embed && /^[ \t]*\r?\n[ \t]*$/.test(gap)) {
        nodes.push({ type: "break" });
      } else {
        nodes.push(...splitTags(gap));
      }
    }
    const label = link.alias || link.target + (link.heading ? " > " + link.heading : "");
    if (link.embed && mediaInfo(link.target)) {
      // Markdown can decode escapes and entities before this pass. Locate the literal
      // token within this text node so repeated images have distinct edit ranges.
      const image: MdNode = { type: "image", url: link.target, alt: link.alias };
      const offset = source.indexOf(link.raw, searchFrom);
      if (position && offset >= 0 && offset + link.raw.length <= (position.end.offset ?? 0)) {
        const prefix = source.slice(position.start.offset, offset);
        const lines = prefix.split("\n");
        const line = position.start.line + lines.length - 1;
        const column = lines.length === 1 ? position.start.column + prefix.length : lines.at(-1)!.length + 1;
        searchFrom = offset + link.raw.length;
        image.position = { start: { line, column, offset }, end: { line, column: column + link.raw.length, offset: searchFrom } };
      }
      nodes.push(image);
    } else if (link.embed) {
      nodes.push({
        type: "wikiEmbed",
        data: { hName: "div", hProperties: { "data-wiki-embed": link.target, "data-wiki-heading": link.heading } },
        children: [{ type: "text", value: label }],
      });
    } else {
      nodes.push({
        type: "link",
        url: wikiHref(link.target, link.heading, false),
        children: [{ type: "text", value: label }],
      });
    }
    cursor = link.end;
  }
  if (cursor < value.length) nodes.push(...splitTags(value.slice(cursor)));
  return nodes;
}

function rewrite(node: MdNode, source: string) {
  if (!node.children || node.type === "code" || node.type === "inlineCode" || node.type === "link") return;
  const children: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && child.value) children.push(...splitText(child.value, child.position, source));
    else {
      rewrite(child, source);
      children.push(child);
    }
  }
  node.children = children;
}

export function remarkWikiLinks() {
  return (tree: MdNode, file: { value: string | Uint8Array }) => rewrite(tree, String(file.value));
}

function calloutText(node: MdNode) {
  const first = node.children?.[0];
  const text = first?.children?.[0];
  return text?.type === "text" ? text.value ?? "" : "";
}

export function remarkCallouts() {
  return (tree: MdNode) => {
    const walk = (node: MdNode) => {
      if (!node.children) return;
      for (const child of node.children) {
        if (child.type === "blockquote") {
          const match = /^\[!([A-Za-z0-9_-]+)\]([+-])?\s*(.*)$/.exec(calloutText(child).split("\n")[0] ?? "");
          if (match) {
            child.data = {
              hName: "aside",
              hProperties: {
                "data-callout": match[1].toLowerCase(),
                "data-callout-fold": match[2] ?? "",
                "data-callout-title": match[3] || match[1],
              },
            };
          }
        }
        walk(child);
      }
    };
    walk(tree);
  };
}

export function replaceInlineQueries(text: string, resolve: (expr: string) => string) {
  return text.replace(/`=\s*([^`]+)`/g, (_all, expr: string) => resolve(expr.trim()));
}
