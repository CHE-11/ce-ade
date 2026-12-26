import { textOffset, type TextSpan } from "./markdown-selection";

export type MappedPoint = { span: TextSpan; pos: number };

function elementOf(node: Node) {
  return node instanceof Element ? node : node.parentElement;
}

export function previewBlocks(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-md-start]:not([data-md-body][hidden] *)"));
}

function blockOf(root: HTMLElement, node: Node) {
  const item = elementOf(node)?.closest<HTMLElement>("[data-md-start]");
  return item && root.contains(item) ? item : null;
}

function firstText(node: Node): Text | null {
  if (node.nodeType === Node.TEXT_NODE) return node as Text;
  for (const child of node.childNodes) {
    const found = firstText(child);
    if (found) return found;
  }
  return null;
}

function lastText(node: Node): Text | null {
  if (node.nodeType === Node.TEXT_NODE) return node as Text;
  for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
    const found = lastText(node.childNodes[index]);
    if (found) return found;
  }
  return null;
}

// Browsers often report a multi-line selection boundary as an element offset.
export function resolveBoundary(node: Node, offset: number, edge: "start" | "end") {
  if (node.nodeType === Node.TEXT_NODE) {
    const length = node.textContent?.length ?? 0;
    return { node, offset: Math.max(0, Math.min(offset, length)) };
  }
  const children = node.childNodes;
  if (!children.length) return { node, offset: 0 };
  if (edge === "start") {
    if (offset >= children.length) {
      const text = lastText(node);
      return text ? { node: text, offset: text.data.length } : { node, offset };
    }
    const text = firstText(children[offset]);
    return text ? { node: text, offset: 0 } : { node: children[offset], offset: 0 };
  }
  if (offset <= 0) {
    const text = firstText(node);
    return text ? { node: text, offset: 0 } : { node, offset: 0 };
  }
  const child = children[Math.min(offset, children.length) - 1];
  const text = lastText(child);
  return text ? { node: text, offset: text.data.length } : { node: child, offset: child.childNodes.length };
}

function nearestBlock(root: HTMLElement, node: Node, edge: "start" | "end") {
  const blocks = previewBlocks(root);
  if (!blocks.length) return null;
  const probe = elementOf(node);
  if (!probe || (probe !== root && !root.contains(probe))) return null;
  if (edge === "start") {
    return blocks.find(block => block.contains(probe) || Boolean(probe.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING)) ?? blocks.at(-1) ?? null;
  }
  return [...blocks].reverse().find(block => block.contains(probe) || Boolean(probe.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_PRECEDING)) ?? blocks[0];
}

export function mapPreviewPoint(
  root: HTMLElement,
  source: string,
  node: Node,
  offset: number,
  extent: (node: HTMLElement | undefined) => TextSpan,
  activeEnd = 0,
  edge?: "start" | "end",
): MappedPoint | null {
  const resolved = edge ? resolveBoundary(node, offset, edge) : node.nodeType === Node.TEXT_NODE ? { node, offset } : resolveBoundary(node, offset, "start");
  const item = blockOf(root, resolved.node) ?? blockOf(root, node) ?? (edge ? nearestBlock(root, node, edge) : nearestBlock(root, node, "start"));
  if (!item) return null;
  const span = extent(item);
  if (resolved.node.nodeType !== Node.TEXT_NODE) return { span, pos: edge === "end" || offset ? span.end : span.start };
  const element = resolved.node.parentElement;
  const run = element?.closest<HTMLElement>("[data-md-text]");
  const prefix = item.closest("[data-offset]") ? activeEnd : 0;
  const hint = run ? prefix + Number(run.dataset.mdText) : undefined;
  const sample = resolved.node.textContent ?? "";
  let pos = textOffset(source, span, sample, resolved.offset, hint);
  if (edge) {
    const range = document.createRange();
    range.selectNodeContents(item);
    try {
      if (edge === "start") range.setEnd(resolved.node, resolved.offset);
      else range.setStart(resolved.node, resolved.offset);
      if (!range.toString().length) pos = span[edge];
    } catch {
      pos = edge === "end" ? span.end : span.start;
    }
  }
  return { span, pos: Math.min(span.end, Math.max(span.start, pos)) };
}

function coveredBlocks(root: HTMLElement, range: Range) {
  return previewBlocks(root).filter(block => {
    try {
      return range.intersectsNode(block);
    } catch {
      return false;
    }
  });
}

export function mapPreviewRange(
  root: HTMLElement,
  source: string,
  range: Range,
  extent: (node: HTMLElement | undefined) => TextSpan,
  activeEnd = 0,
) {
  let left = mapPreviewPoint(root, source, range.startContainer, range.startOffset, extent, activeEnd, "start");
  let right = mapPreviewPoint(root, source, range.endContainer, range.endOffset, extent, activeEnd, "end");
  const hit = !left || !right || right.pos <= left.pos ? coveredBlocks(root, range) : [];
  if ((!left || !right) && hit.length) {
    if (!left) {
      const span = extent(hit[0]);
      left = { span, pos: span.start };
    }
    if (!right) {
      const span = extent(hit[hit.length - 1]);
      right = { span, pos: span.end };
    }
  }
  if (left && right && right.pos <= left.pos && !range.collapsed && hit.length) {
    const start = extent(hit[0]);
    const end = extent(hit[hit.length - 1]);
    left = { span: start, pos: start.start };
    right = { span: end, pos: end.end };
  }
  if (!left || !right || right.pos <= left.pos) return null;
  return { left, right };
}
