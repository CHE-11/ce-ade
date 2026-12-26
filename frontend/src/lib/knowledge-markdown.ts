import { defaultUrlTransform } from "react-markdown";
import { extractWikiLinks, wikiHref } from "./knowledge-wiki";

type MdNode = {
  type: string;
  value?: string;
  url?: string;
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

function splitText(value: string): MdNode[] {
  const links = extractWikiLinks(value);
  if (!links.length) return splitTags(value);
  const nodes: MdNode[] = [];
  let cursor = 0;
  for (const link of links) {
    if (link.start > cursor) nodes.push(...splitTags(value.slice(cursor, link.start)));
    const label = link.alias || link.target + (link.heading ? " > " + link.heading : "");
    if (link.embed) {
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

function rewrite(node: MdNode) {
  if (!node.children || node.type === "code" || node.type === "inlineCode" || node.type === "link") return;
  const children: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && child.value) children.push(...splitText(child.value));
    else {
      rewrite(child);
      children.push(child);
    }
  }
  node.children = children;
}

export function remarkWikiLinks() {
  return (tree: MdNode) => rewrite(tree);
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
