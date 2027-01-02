import { createRoot, type Root } from "react-dom/client";
import { isLargePaste } from "../../lib/agent-context";
import { fenceCode } from "../../lib/markdown-fences";
import { beginInteraction, finishInteraction } from "../../lib/interaction-metrics";
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type ClipboardEvent as ReactClipboardEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { composerParts, movePlainMentions, mentionSpans, mentionTokenLabel, removeMentionSpan, tidyMentionDeletion, type MentionSpan } from "../../lib/agent-mentions";
import { domId } from "../../lib/tree";
import { MentionChipFace, mentionChipClass, openMentionFile } from "./MentionChip";

export type ComposerInputHandle = {
  readValue: () => string;
  focus: () => void;
  focusAtLastCaret: () => void;
  caret: () => number;
  /** Use the last editing position while a toolbar menu or drag target has focus. */
  editingCaret: () => number;
  chips: () => MentionSpan[];
  restore: (caret: number, chips: MentionSpan[]) => void;
  placeCaret: (offset: number) => void;
  insertText: (text: string, format?: "code") => void;
  /** True when a chip or expanded mention owns this `@token` range, so the mention menu should stay closed. */
  ownsMention: (start: number, end: number) => boolean;
};

type Props = {
  id: string;
  value: string;
  disabled: boolean;
  placeholder: string;
  spellCheck?: boolean;
  onValue: (value: string, caret: number, inputType: string) => void;
  onCaret: (caret: number, chips?: MentionSpan[]) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  /** Return true when the paste was handled, such as an image or video. */
  onPaste: (event: ReactClipboardEvent<HTMLDivElement>) => boolean;
  onLargePaste?: (text: string, code: boolean) => void;
  onBlur: () => void;
};

type Flat =
  | { kind: "text"; node: Text; text: string }
  | { kind: "chip"; node: HTMLElement; token: string }
  | { kind: "break"; node: Node };

const CARETS = new Set(["ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);
const EDITOR_STYLE = { fontSize: "var(--chat-text-size)", lineHeight: "var(--chat-line-height)" } as const;

function visibleLength(raw: string) {
  let count = 0;
  for (const char of raw) if (char !== "\u200b") count += 1;
  return count;
}

function visibleOffset(raw: string, offset: number) {
  let count = 0;
  const end = Math.min(Math.max(0, offset), raw.length);
  for (let index = 0; index < end; index += 1) if (raw[index] !== "\u200b") count += 1;
  return count;
}

function rawOffset(raw: string, visible: number) {
  let seen = 0;
  for (let index = 0; index < raw.length; index += 1) {
    if (seen === visible) return index;
    if (raw[index] !== "\u200b") seen += 1;
  }
  return raw.length;
}

function isEmptyEditor(root: HTMLElement) {
  return root.childNodes.length === 0 || (root.childNodes.length === 1 && root.firstChild instanceof HTMLBRElement);
}

/** One walk for the stored text and the caret. Divs from the browser become newlines, matching `flatten`. */
function scan(root: HTMLElement, target: Node | null, targetOffset: number) {
  let text = "";
  let caret: number | null = null;
  const marked = () => caret != null;

  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.textContent ?? "";
      if (node === target) caret = text.length + visibleOffset(raw, targetOffset);
      text += raw.replaceAll("\u200b", "");
      return;
    }
    if (node instanceof HTMLBRElement) {
      if (node.dataset.trailingBreak === "true") return;
      if (node === target) caret = text.length;
      text += "\n";
      return;
    }
    if (node instanceof HTMLElement && node.dataset.mentionToken != null) {
      if (node === target) caret = text.length + (targetOffset > 0 ? node.dataset.mentionToken.length + 1 : 0);
      text += `@${node.dataset.mentionToken}`;
      return;
    }
    if (node instanceof HTMLElement && (node.tagName === "DIV" || node.tagName === "P")) {
      if (text.length > 0 && !text.endsWith("\n")) text += "\n";
      const children = [...node.childNodes];
      for (let index = 0; index < children.length; index += 1) {
        if (node === target && index === targetOffset) caret = text.length;
        visit(children[index]);
      }
      if (node === target && targetOffset >= children.length) caret = text.length;
      return;
    }
    if (node instanceof HTMLElement) {
      const children = [...node.childNodes];
      for (let index = 0; index < children.length; index += 1) {
        if (node === target && index === targetOffset) caret = text.length;
        visit(children[index]);
      }
      if (node === target && targetOffset >= children.length) caret = text.length;
    }
  };

  const children = [...root.childNodes];
  for (let index = 0; index < children.length; index += 1) {
    if (target === root && index === targetOffset) caret = text.length;
    visit(children[index]);
  }
  if (target === root && targetOffset >= children.length) caret = text.length;
  if (isEmptyEditor(root)) return { text: "", caret: caret ?? 0 };
  return { text, caret: marked() ? caret : text.length };
}

function readText(root: HTMLElement) {
  return scan(root, null, 0).text;
}

function flatten(root: HTMLElement): Flat[] {
  const out: Flat[] = [];
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out.push({ kind: "text", node: node as Text, text: (node.textContent ?? "").replaceAll("\u200b", "") });
      return;
    }
    if (node instanceof HTMLBRElement) {
      if (node.dataset.trailingBreak === "true") return;
      out.push({ kind: "break", node });
      return;
    }
    if (node instanceof HTMLElement && node.dataset.mentionToken != null) {
      out.push({ kind: "chip", node, token: node.dataset.mentionToken });
      return;
    }
    if (node instanceof HTMLElement && (node.tagName === "DIV" || node.tagName === "P")) {
      if (out.length > 0 && out[out.length - 1]?.kind !== "break") out.push({ kind: "break", node });
      for (const child of node.childNodes) visit(child);
      return;
    }
    if (node instanceof HTMLElement) {
      for (const child of node.childNodes) visit(child);
    }
  };
  for (const child of root.childNodes) visit(child);
  return out;
}

function itemLength(item: Flat) {
  if (item.kind === "text") return item.text.length;
  if (item.kind === "chip") return item.token.length + 1;
  return 1;
}

/** One DOM walk for text, caret, and whether the browser left the field clean. */
function scanEditor(root: HTMLElement) {
  const selection = window.getSelection();
  const target = selection?.anchorNode && root.contains(selection.anchorNode) ? selection.anchorNode : null;
  const scanned = scan(root, target, selection?.anchorOffset ?? 0);
  return { text: scanned.text, caret: scanned.caret ?? scanned.text.length, clean: isClean(root) };
}

function isClean(root: HTMLElement) {
  if (isEmptyEditor(root)) return true;
  for (const node of root.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) continue;
    if (node instanceof HTMLBRElement && node.dataset.trailingBreak === "true") continue;
    if (node instanceof HTMLElement && node.dataset.mentionToken != null) continue;
    return false;
  }
  return true;
}

function isSkippable(node: Node | null): node is Text {
  return node?.nodeType === Node.TEXT_NODE && (node.textContent ?? "").replaceAll("\u200b", "") === "";
}

function caretOffset(root: HTMLElement) {
  if (isEmptyEditor(root)) return 0;
  const selection = window.getSelection();
  if (!selection?.anchorNode || !root.contains(selection.anchorNode)) return readText(root).length;
  return scan(root, selection.anchorNode, selection.anchorOffset).caret ?? readText(root).length;
}

function setCaretOffset(root: HTMLElement, offset: number) {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  if (isEmptyEditor(root)) {
    range.setStart(root, 0);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return;
  }
  let left = Math.max(0, offset);
  for (const item of flatten(root)) {
    const len = itemLength(item);
    if (item.kind === "text") {
      if (left <= len) {
        range.setStart(item.node, rawOffset(item.node.textContent ?? "", left));
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
      left -= len;
      continue;
    }
    if (item.kind === "chip") {
      if (left <= 0) {
        range.setStartBefore(item.node);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
      if (left < len) {
        range.setStartAfter(item.node);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
      left -= len;
      continue;
    }
    if (left <= 0) {
      range.setStartBefore(item.node);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    left -= 1;
  }
  range.selectNodeContents(root);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function chipFrom(start: Node | null, direction: "previousSibling" | "nextSibling") {
  let current = start;
  while (isSkippable(current)) current = current?.[direction] ?? null;
  if (current instanceof HTMLElement && current.dataset.mentionToken != null) return current;
  return null;
}

function adjacentChip(root: HTMLElement, side: "before" | "after") {
  const selection = window.getSelection();
  if (!selection?.isCollapsed || !selection.anchorNode || !root.contains(selection.anchorNode)) return null;
  const node = selection.anchorNode;
  const offset = selection.anchorOffset;
  if (node.nodeType === Node.TEXT_NODE) {
    const raw = node.textContent ?? "";
    const at = visibleOffset(raw, offset);
    if (side === "before" && at === 0) return chipFrom(node.previousSibling, "previousSibling");
    if (side === "after" && at === visibleLength(raw)) return chipFrom(node.nextSibling, "nextSibling");
    return null;
  }
  if (node instanceof HTMLElement) {
    const child = node.childNodes[side === "before" ? offset - 1 : offset] ?? null;
    return chipFrom(child, side === "before" ? "previousSibling" : "nextSibling");
  }
  return null;
}

function needsSpaceBeforeInsert(root: HTMLElement) {
  if (!adjacentChip(root, "before")) return false;
  const selection = window.getSelection();
  if (!selection?.anchorNode || selection.anchorNode.nodeType !== Node.TEXT_NODE) return true;
  const raw = selection.anchorNode.textContent ?? "";
  const offset = selection.anchorOffset;
  const before = raw.slice(0, offset).replaceAll("\u200b", "");
  const after = raw.slice(offset).replaceAll("\u200b", "");
  if (before.length > 0 && /\s$/.test(before)) return false;
  if (after.length > 0 && /^\s/.test(after)) return false;
  return true;
}

function placeCaretNow(root: HTMLElement, offset: number) {
  root.focus({ preventScroll: true });
  setCaretOffset(root, offset);
}

function offsetOfChip(root: HTMLElement, chip: HTMLElement) {
  let offset = 0;
  for (const item of flatten(root)) {
    if (item.kind === "chip" && item.node === chip) return offset;
    offset += itemLength(item);
  }
  return offset;
}

function ownsChip(root: HTMLElement, start: number, end: number) {
  let offset = 0;
  for (const item of flatten(root)) {
    if (item.kind === "chip") {
      const len = item.token.length + 1;
      if (offset === start && offset + len === end) return true;
      offset += len;
      continue;
    }
    offset += itemLength(item);
  }
  return false;
}

const chipRoots = new WeakMap<HTMLElement, Root[]>();

function unmountChips(root: HTMLElement) {
  const roots = chipRoots.get(root);
  if (!roots) return;
  chipRoots.delete(root);
  for (const item of roots) queueMicrotask(() => item.unmount());
}

function chipsHealthy(root: HTMLElement) {
  const hosts = root.querySelectorAll("[data-mention-token]").length;
  const roots = chipRoots.get(root);
  if (hosts === 0) return roots == null || roots.length === 0;
  return roots != null && roots.length === hosts;
}

function chipSpans(root: HTMLElement) {
  const spans: MentionSpan[] = [];
  if (!root.querySelector("[data-mention-token]")) return spans;
  let start = 0;
  for (const item of flatten(root)) {
    const end = start + itemLength(item);
    if (item.kind === "chip") spans.push({ start, end, token: item.token });
    start = end;
  }
  return spans;
}

type ChipAction = (chip: HTMLElement, remove: boolean) => void;

function createChip(id: string, index: number, token: string, onChip: ChipAction) {
  const chipId = domId(`${id}-file`, `${index}:${token}`);
  const chip = document.createElement("span");
  chip.id = chipId;
  chip.contentEditable = "false";
  chip.dataset.mentionToken = token;
  const view = mentionTokenLabel(token);
  chip.className = mentionChipClass(true);
  chip.title = view.title;
  chip.setAttribute("role", "button");
  chip.setAttribute("aria-label", `Edit ${view.label}`);
  const body = document.createElement("span");
  body.id = `${chipId}-body`;
  body.dataset.chipBody = "true";
  body.className = "contents";
  chip.append(body);
  chip.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const remove = event.target instanceof Element && !!event.target.closest("[data-remove-mention]");
    if (!remove && (event.ctrlKey || event.metaKey)) void openMentionFile(view);
    else onChip(chip, remove);
  });
  return chip;
}

function paintEditor(root: HTMLElement, id: string, value: string, caret: number | null, onChip: ChipAction, chips?: MentionSpan[], plainStarts?: ReadonlySet<number>) {
  unmountChips(root);
  if (value === "") {
    const br = document.createElement("br");
    br.id = `${id}-caret`;
    root.replaceChildren(br);
    return;
  }
  const fragment = document.createDocumentFragment();
  let mentionIndex = 0;
  for (const part of composerParts(value, chips ? null : caret, chips, plainStarts)) {
    if (part.kind === "text") {
      fragment.append(document.createTextNode(part.text));
      continue;
    }
    fragment.append(createChip(id, mentionIndex, part.token, onChip));
    mentionIndex += 1;
  }
  if (fragment.lastChild instanceof HTMLElement) fragment.append(document.createTextNode(""));
  if (value.endsWith("\n")) {
    const br = document.createElement("br");
    br.dataset.trailingBreak = "true";
    fragment.append(br);
  }
  root.replaceChildren(fragment);
  const roots: Root[] = [];
  for (const chip of root.querySelectorAll<HTMLElement>("[data-mention-token]")) {
    const body = chip.querySelector<HTMLElement>("[data-chip-body]");
    if (!body) continue;
    const reactRoot = createRoot(body);
    reactRoot.render(<MentionChipFace id={chip.id} token={chip.dataset.mentionToken ?? ""} />);
    roots.push(reactRoot);
  }
  chipRoots.set(root, roots);
}

function writeClipboard(event: ReactClipboardEvent<HTMLDivElement>, cut: boolean) {
  const root = event.currentTarget;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !selection.anchorNode || !root.contains(selection.anchorNode)) return;
  const box = document.createElement("div");
  box.append(selection.getRangeAt(0).cloneContents());
  event.preventDefault();
  event.clipboardData.setData("text/plain", readText(box));
  if (!cut) return;
  selection.getRangeAt(0).deleteContents();
  root.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteByCut" }));
}

export const ComposerInput = forwardRef<ComposerInputHandle, Props>(function ComposerInput(
  { id, value, disabled, placeholder, spellCheck = false, onValue, onCaret, onKeyDown, onPaste, onLargePaste, onBlur },
  ref,
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef(value);
  const caretRef = useRef(0);
  const queuedCaret = useRef<number | null>(null);
  const plainStarts = useRef(new Set<number>());
  const restoredChips = useRef<MentionSpan[] | undefined>(undefined);
  /** Caret requested by placeCaret. Kept until after paint so a mention insert lands after the chip. */
  const pendingPlace = useRef<number | null>(null);
  const placeSerial = useRef(0);
  const fromEditor = useRef(false);
  const paintGeneration = useRef(0);
  const composing = useRef(false);
  const inserting = useRef(false);
  const verifiedValue = useRef<string | null>(null);
  const onValueRef = useRef(onValue);
  const onCaretRef = useRef(onCaret);
  const onKeyDownRef = useRef(onKeyDown);
  const onPasteRef = useRef(onPaste);
  const chipActionRef = useRef<ChipAction>(() => undefined);
  valueRef.current = value;
  onValueRef.current = onValue;
  onCaretRef.current = onCaret;
  onKeyDownRef.current = onKeyDown;
  onPasteRef.current = onPaste;

  const emit = (next: string, caret: number, place: boolean, inputType = "") => {
    plainStarts.current = movePlainMentions(plainStarts.current, valueRef.current, next, caret);
    fromEditor.current = true;
    caretRef.current = caret;
    if (place) queuedCaret.current = caret;
    onValueRef.current(next, caret, inputType);
  };

  const insertText = (root: HTMLElement, text: string, format?: "plain" | "code") => {
    if (disabled || inserting.current) return;
    // Check the raw clipboard before adding spaces, code fences or editable DOM nodes.
    if (onLargePaste && isLargePaste(text)) return onLargePaste(text, format === "code");
    if (format === "plain" && needsSpaceBeforeInsert(root)) text = " " + text;
    if (format === "code") text = (valueRef.current ? "\n" : "") + fenceCode(text) + "\n";
    inserting.current = true;
    root.focus({ preventScroll: true });
    const wrote = document.execCommand("insertText", false, text);
    inserting.current = false;
    if (wrote) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    root.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  };

  chipActionRef.current = (chip, remove) => {
    const root = rootRef.current;
    if (!root) return;
    const token = chip.dataset.mentionToken ?? "";
    const start = offsetOfChip(root, chip);
    const text = readText(root);
    const end = start + token.length + 1;
    if (!remove) {
      const chips = chipSpans(root).filter((span) => span.start !== start);
      plainStarts.current.add(start);
      paintEditor(root, id, text, end, (node, drop) => chipActionRef.current(node, drop), chips);
      caretRef.current = end;
      placeCaretNow(root, end);
      onCaretRef.current(end, chips);
      return;
    }
    const next = removeMentionSpan(text, start, end);
    emit(next.text, next.caret, true);
  };

  useImperativeHandle(ref, () => ({
    readValue() {
      const root = rootRef.current;
      return root && !composing.current ? readText(root) : valueRef.current;
    },
    focus() {
      rootRef.current?.focus({ preventScroll: true });
    },
    focusAtLastCaret() {
      const root = rootRef.current;
      if (root) placeCaretNow(root, caretRef.current);
    },
    caret() {
      const root = rootRef.current;
      return root ? caretOffset(root) : valueRef.current.length;
    },
    editingCaret() {
      const root = rootRef.current;
      return root && document.activeElement === root ? caretOffset(root) : caretRef.current;
    },
    chips() {
      const root = rootRef.current;
      return root ? chipSpans(root) : [];
    },
    restore(caret, chips) {
      restoredChips.current = chips;
      this.placeCaret(caret);
    },
    placeCaret(offset: number) {
      queuedCaret.current = offset;
      pendingPlace.current = offset;
      caretRef.current = offset;
      const serial = ++placeSerial.current;
      const restore = () => {
        if (placeSerial.current !== serial || pendingPlace.current !== offset) return;
        const root = rootRef.current;
        if (!root) return;
        placeCaretNow(root, offset);
      };
      // The value update paints in a layout effect. Restore again after that paint,
      // and once more on the next frame in case Tab moves the selection to the end.
      queueMicrotask(restore);
      requestAnimationFrame(() => {
        restore();
        if (placeSerial.current === serial) pendingPlace.current = null;
      });
    },
    insertText(text, format) {
      const root = rootRef.current;
      if (root) insertText(root, text, format);
    },
    ownsMention(start: number, end: number) {
      const root = rootRef.current;
      return plainStarts.current.has(start) || !!root && ownsChip(root, start, end);
    },
  }));

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || composing.current) return;
    finishInteraction("typing");
    paintGeneration.current += 1;
    const queued = queuedCaret.current ?? pendingPlace.current;
    const editorEdit = fromEditor.current;
    queuedCaret.current = null;
    fromEditor.current = false;
    if (verifiedValue.current === value && queued == null) return;
    const scanned = root.dataset.painted === "1" ? scanEditor(root) : null;
    const intact = Boolean(scanned && scanned.clean && scanned.text === value && chipsHealthy(root));
    const chips = restoredChips.current;
    if (chips) {
      const shown = new Set(chips.map((span) => span.start));
      plainStarts.current = new Set(mentionSpans(value).map((span) => span.start).filter((start) => !shown.has(start)));
    } else if (!editorEdit && scanned) {
      plainStarts.current = movePlainMentions(plainStarts.current, scanned.text, value, queued);
    }
    restoredChips.current = undefined;
    if (intact && !chips) {
      verifiedValue.current = value;
      if (queued != null) placeCaretNow(root, queued);
      return;
    }
    const caret = queued ?? (editorEdit ? caretRef.current : document.activeElement === root ? value.length : null);
    paintEditor(root, id, value, caret, (chip, remove) => chipActionRef.current(chip, remove), chips, plainStarts.current);
    root.dataset.painted = "1";
    verifiedValue.current = value;
    if (caret != null && (queued != null || editorEdit || document.activeElement === root)) {
      caretRef.current = caret;
      placeCaretNow(root, caret);
    }
  });

  useLayoutEffect(() => {
    const root = rootRef.current;
    return () => {
      verifiedValue.current = null;
      if (root) unmountChips(root);
    };
  }, []);

  const commitDom = (inputType = "") => {
    const root = rootRef.current;
    if (!root || composing.current) return;
    pendingPlace.current = null;
    placeSerial.current += 1;
    beginInteraction("typing");
    const scanned = scanEditor(root);
    const tidied = tidyMentionDeletion(valueRef.current, scanned.text);
    const next = tidied?.text ?? scanned.text;
    const dirty = !scanned.clean || tidied != null;
    verifiedValue.current = dirty ? null : next;
    const caret = tidied?.caret ?? scanned.caret;
    emit(next, caret, dirty, inserting.current ? "" : inputType);
  };

  return (
    <div id={`${id}-wrap`} className={disabled ? "relative overflow-hidden opacity-50" : "relative overflow-hidden"}>
      {value === "" ? (
        <span
          id={`${id}-placeholder`}
          className="pointer-events-none absolute inset-0 overflow-hidden px-2.5 py-2 text-zinc-600"
          style={EDITOR_STYLE}
        >
          {placeholder}
        </span>
      ) : null}
      <div
        id={id}
        ref={rootRef}
        data-composer-input=""
        role="textbox"
        aria-multiline="true"
        aria-placeholder={placeholder}
        aria-disabled={disabled}
        contentEditable={disabled ? false : true}
        suppressContentEditableWarning
        spellCheck={spellCheck}
        autoCapitalize="none"
        autoCorrect="off"
        data-1p-ignore="true"
        data-lpignore="true"
        tabIndex={disabled ? -1 : 0}
        onInput={(event) => commitDom((event.nativeEvent as InputEvent).inputType)}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          commitDom();
        }}
        onBlur={onBlur}
        onMouseUp={() => {
          pendingPlace.current = null;
          placeSerial.current += 1;
          const root = rootRef.current;
          if (!root) return;
          const caret = caretOffset(root);
          caretRef.current = caret;
          onCaretRef.current(caret);
        }}
        onKeyUp={(event) => {
          const root = rootRef.current;
          if (!root) return;
          if (event.key === "Tab" && pendingPlace.current != null) {
            placeCaretNow(root, pendingPlace.current);
            caretRef.current = pendingPlace.current;
            onCaretRef.current(pendingPlace.current);
            return;
          }
          if (!CARETS.has(event.key)) return;
          const caret = caretOffset(root);
          caretRef.current = caret;
          onCaretRef.current(caret);
        }}
        onBeforeInput={(event) => {
          if (composing.current || event.nativeEvent.isComposing || inserting.current) return;
          const inputType = event.nativeEvent.inputType;
          if (inputType === "insertParagraph" || inputType === "insertLineBreak") {
            event.preventDefault();
            return;
          }
          if (inputType !== "insertText" || event.data == null || /^\s/.test(event.data)) return;
          const root = rootRef.current;
          if (!root || !needsSpaceBeforeInsert(root)) return;
          event.preventDefault();
          insertText(root, ` ${event.data}`);
        }}
        onKeyDown={(event) => {
          const root = rootRef.current;
          if (!root || event.nativeEvent.isComposing) {
            onKeyDownRef.current(event);
            return;
          }
          const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
          if (event.key === "Backspace" && plain) {
            const chip = adjacentChip(root, "before");
            if (chip) {
              event.preventDefault();
              chipActionRef.current(chip, true);
              return;
            }
          }
          if (event.key === "Delete" && plain) {
            const chip = adjacentChip(root, "after");
            if (chip) {
              event.preventDefault();
              chipActionRef.current(chip, true);
              return;
            }
          }
          onKeyDownRef.current(event);
        }}
        onPaste={(event) => {
          if (onPasteRef.current(event)) return;
          event.preventDefault();
          const root = rootRef.current;
          if (!root) return;
          insertText(root, event.clipboardData.getData("text/plain"), "plain");
        }}
        onCopy={(event) => writeClipboard(event, false)}
        onCut={(event) => writeClipboard(event, true)}
        className="block max-h-60 min-h-[58px] w-full overflow-y-auto bg-transparent px-2.5 py-2 break-words whitespace-pre-wrap text-zinc-100 outline-none select-text"
        style={EDITOR_STYLE}
      />
    </div>
  );
});
