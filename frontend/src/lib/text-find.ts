export const CLOSE_TEXT_FIND = "ce-ade-close-text-find";
export const CLOSE_TERMINAL_FIND = "ce-ade-close-terminal-find";

const MATCH = "ce-ade-find";
const CURRENT = "ce-ade-find-current";
const RELATIVE = "text-find-relative";

export type FindAction = "open" | "next" | "previous";

/** Ctrl+F opens find. F3 and Shift+F3 walk matches. */
export function findAction(event: { ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; code: string; isComposing?: boolean }): FindAction | null {
  if (event.isComposing || event.altKey) return null;
  const mod = event.ctrlKey || event.metaKey;
  if (mod && !event.shiftKey && event.code === "KeyF") return "open";
  if (!mod && event.code === "F3") return event.shiftKey ? "previous" : "next";
  return null;
}

function skipped(node: Node) {
  const parent = node.parentElement;
  if (!parent) return true;
  return Boolean(parent.closest("[data-find-bar], [hidden], .hidden"));
}

/** Text matches inside `root`, skipping the find bar and hidden subtrees. */
export function findRanges(root: HTMLElement, query: string, caseSensitive: boolean) {
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (skipped(node)) return NodeFilter.FILTER_REJECT;
      const value = node.nodeValue;
      if (!value || !value.trim()) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let current = walker.nextNode();
  while (current) {
    const text = current.nodeValue ?? "";
    const haystack = caseSensitive ? text : text.toLowerCase();
    let from = 0;
    while (from <= haystack.length - needle.length) {
      const at = haystack.indexOf(needle, from);
      if (at < 0) break;
      const range = document.createRange();
      range.setStart(current, at);
      range.setEnd(current, at + needle.length);
      ranges.push(range);
      from = at + needle.length;
    }
    current = walker.nextNode();
  }
  return ranges;
}

export function paintMatches(ranges: Range[], index: number) {
  const highlights = CSS.highlights;
  if (!highlights || typeof Highlight === "undefined") return;
  const others = ranges.filter((_, item) => item !== index);
  const current = index >= 0 && ranges[index] ? [ranges[index]] : [];
  highlights.set(MATCH, new Highlight(...others));
  highlights.set(CURRENT, new Highlight(...current));
}

export function clearMatches() {
  CSS.highlights?.delete(MATCH);
  CSS.highlights?.delete(CURRENT);
}

export function revealRange(range: Range) {
  const node = range.startContainer;
  const element = node instanceof Element ? node : node.parentElement;
  element?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function visibleRoot(element: HTMLElement | null): element is HTMLElement {
  return Boolean(element?.isConnected && element.checkVisibility());
}

/** Absolute find bar needs a positioned root. Only static boxes get a class. */
export function markRelative(root: HTMLElement) {
  if (getComputedStyle(root).position === "static") root.classList.add(RELATIVE);
}

export function restoreRelative(root: HTMLElement) {
  root.classList.remove(RELATIVE);
}
