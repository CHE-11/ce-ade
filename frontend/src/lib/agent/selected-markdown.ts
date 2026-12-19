// The menu takes focus before its command runs. Keep the original range for
// native copy (both HTML and plain text), and snapshot Markdown while opening.
export function transcriptSelection(panel: Element, selection = window.getSelection()) {
  if (!selection?.anchorNode || !panel.contains(selection.anchorNode) ||
      (selection.focusNode && !panel.contains(selection.focusNode))) return null;
  const text = selection.toString();
  if (!text) return null;
  const range = selection.rangeCount === 1 ? selection.getRangeAt(0).cloneRange() : null;
  return {
    text,
    markdown: selectedMarkdown(selection, panel) ?? text,
    async copy() {
      if (range && panel.contains(range.commonAncestorContainer)) {
        selection.removeAllRanges();
        selection.addRange(range);
        if (selection.toString() === text && document.execCommand("copy")) return;
      }
      await navigator.clipboard.writeText(text);
    },
  };
}

// Walk from the message root so even a selection inside a single text node
// retains its enclosing formatting. Range.cloneContents() drops those ancestors.
export function selectedMarkdown(selection: Selection | null, panel: Element) {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const root = common.nodeType === 1 ? common as Element : common.parentElement;
  if (!root) return null;
  const message = root.closest(".agent-markdown");
  if (!panel.contains(message ?? root)) return null;

  function render(node: Node): string {
    if (!range.intersectsNode(node)) return "";
    if (node.nodeType === 3) {
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : undefined;
      return (node.nodeValue ?? "").slice(start, end);
    }

    const el = node as HTMLElement;
    const tag = el.tagName;
    if (tag === "BUTTON" || el.getAttribute?.("aria-hidden") === "true") return "";
    const parts = Array.from(el.childNodes, render);
    const text = parts.join("");
    if (tag === "BR") return "  \n";
    if (tag === "HR") return "---";
    if (tag === "IMG") return "![" + (el.getAttribute("alt") ?? "") + "](" + (el.getAttribute("src") ?? "") + ")";
    if (tag === "INPUT") return (el as HTMLInputElement).checked ? "[x]" : "[ ]";
    if (!text) return "";

    if (tag === "DIV" || tag === "BLOCKQUOTE") {
      const blocks = parts.filter(part => part.trim()).join("\n\n");
      return tag === "BLOCKQUOTE" ? blocks.replace(/^/gm, "> ") : blocks;
    }
    if (/^H[1-6]$/.test(tag)) return "#".repeat(Number(tag[1])) + " " + text;
    if (tag === "STRONG") return "**" + text + "**";
    if (tag === "EM") return "*" + text + "*";
    if (tag === "DEL") return "~~" + text + "~~";
    if (tag === "A" && el.hasAttribute("href")) return "[" + text + "](" + el.getAttribute("href") + ")";
    if (tag === "CODE") {
      let ticks = 0;
      for (const match of text.matchAll(/`+/g)) ticks = Math.max(ticks, match[0].length);
      if (el.parentElement?.tagName === "PRE") {
        const fence = "`".repeat(Math.max(3, ticks + 1));
        const language = el.className.match(/\blanguage-(\S+)/)?.[1] ?? "";
        return fence + language + "\n" + text.replace(/\n$/, "") + "\n" + fence;
      }
      const marker = "`".repeat(ticks + 1);
      const pad = /^`|`$/.test(text) ? " " : "";
      return marker + pad + text + pad + marker;
    }
    if (["UL", "OL", "TABLE", "THEAD", "TBODY"].includes(tag)) {
      return parts.filter(part => part.trim()).join("\n");
    }
    if (tag === "LI") {
      const list = el.parentElement as HTMLOListElement;
      const marker = list.tagName === "OL" ? String(list.start + Array.from(list.children).indexOf(el)) + ". " : "- ";
      return marker + text.trim().replace(/\n/g, "\n" + " ".repeat(marker.length));
    }
    if (tag === "TR") {
      const cells = parts.filter((_, i) => el.childNodes[i].nodeType === 1);
      const row = "| " + cells.map(cell => cell.replaceAll("|", "\\|")).join(" | ") + " |";
      return el.parentElement?.tagName === "THEAD" ? row + "\n|" + " --- |".repeat(cells.length) : row;
    }
    return text;
  }

  // Include plain user prompts when the selection spans multiple messages.
  if (!message && !root.querySelector(".agent-markdown")) return null;
  return render(message ?? root) || null;
}
