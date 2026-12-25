import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { editor } from "monaco-editor";
import { monaco } from "../../lib/monaco/setup";
import { openAppLink } from "../../lib/open-link";
import { useEditor } from "../../lib/stores/editor";
import type { Workspace } from "../../lib/use-git-ui";
import { cn } from "../../lib/cn";
import { PullRequestMarkdown } from "../Panels/PullRequestsPanel/PullRequestMarkdown";
import { markdownTarget, findHeading } from "../../lib/markdown-links";
import { moveFolds } from "../../lib/markdown-sections";
import { extendSelection, selectionWindow, textOffset, type TextSpan } from "../../lib/markdown-selection";
import { MarkdownFolds, MarkdownSection } from "./MarkdownSection";

export type MarkdownView = { key: string; live: boolean; heading?: string | number };
type Props = {
  project: string;
  groupId: string;
  path: string;
  workspace: Workspace;
  view: MarkdownView;
  setView: (view: MarkdownView) => void;
  model: editor.ITextModel | null;
  readingPosition: RefObject<{ path: string; line: number }>;
};
type Block = TextSpan & { caret: number; selectionEnd?: number; backward?: boolean; view: MarkdownView };
const Rendered = memo(PullRequestMarkdown);

function blocks(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-md-start]:not([data-md-body][hidden] *)"));
}

function lineOf(element: HTMLElement) {
  return Number(element.dataset.mdStart) + Number(element.closest<HTMLElement>("[data-offset]")?.dataset.offset ?? 0);
}

export function MarkdownPreview({ groupId, project, path, workspace, view, setView, model, readingPosition }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const suppressClick = useRef(false);
  const draggingField = useRef(false);
  const [source, setSource] = useState(() => model?.getValue(monaco.editor.EndOfLinePreference.LF) ?? "");
  const [block, setBlock] = useState<Block | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<number>>(() => new Set());
  const focusFold = useRef<number | null>(null);
  const revealHeading = useRef<HTMLElement | null>(null);
  const writing = useRef(false);
  const key = project + "\0" + path;
  const id = "markdown-preview-" + groupId;
  // Navigation restores the complete rendered document before looking up a heading.
  const active = view.live && block?.view === view ? block : null;
  const before = active ? source.slice(0, active.start) : source;
  const after = active ? source.slice(active.end) : "";
  const value = active ? source.slice(active.start, active.end) : "";
  const startLine = active ? before.split("\n").length : 1;
  const endLine = startLine + value.split("\n").length - 1;

  const toggle = useCallback((line: number) => {
    // Rejoin both fragments before hiding a section containing the live editor.
    setBlock(null);
    focusFold.current = line;
    setFolded(current => {
      const next = new Set(current);
      if (!next.delete(line)) next.add(line);
      return next;
    });
  }, []);

  // Ordinary typing leaves both rendered fragments and their controls intact.
  const continues = !!active;
  const prefixFolds = useMemo(() => ({ id, folded, toggle, offset: 0, continues }), [id, folded, toggle, continues]);
  const suffixFolds = useMemo(() => ({ id, folded, toggle, offset: endLine - 1, continues: false }), [id, folded, toggle, endLine]);

  useLayoutEffect(() => {
    if (focusFold.current !== null) {
      document.getElementById(id + "-section-" + focusFold.current + "-toggle")?.focus({ preventScroll: true });
      focusFold.current = null;
    }
    revealHeading.current?.scrollIntoView({ block: "start" });
    revealHeading.current = null;
  }, [folded, id]);

  useEffect(() => {
    if (!model) return;
    const refresh = () => {
      if (writing.current) return;
      setBlock(null);
      setFolded(new Set());
      setSource(model.getValue(monaco.editor.EndOfLinePreference.LF));
    };

    setSource(model.getValue(monaco.editor.EndOfLinePreference.LF));
    const listener = model.onDidChangeContent(refresh);
    return () => listener.dispose();
  }, [model]);

  useLayoutEffect(() => {
    setBlock(null);
    const pane = root.current;
    if (!pane) return;
    if (view.heading !== undefined) {
      const headings = Array.from(pane.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"));
      const target = typeof view.heading === "number"
        ? headings.find(heading => lineOf(heading) === view.heading)
        : findHeading(headings, view.heading);
      if (target) {
        // Keep hidden headings in the document for duplicate slug resolution.
        const ancestors: number[] = [];
        for (let parent = target.parentElement; parent && parent !== pane; parent = parent.parentElement) {
          if (parent.hidden && parent.dataset.mdBody) ancestors.push(Number(parent.dataset.mdBody));
        }
        if (ancestors.length) {
          revealHeading.current = target;
          setFolded(current => {
            const next = new Set(current);
            for (const line of ancestors) next.delete(line);
            return next;
          });
        } else target.scrollIntoView({ block: "start" });
      } else if (!view.heading) pane.scrollTop = 0;
      else workspace.reportError("Heading not found: " + view.heading);

      return;
    }
    if (readingPosition.current.path !== key) return;
    const line = readingPosition.current.line;
    const items = blocks(pane);
    const item = items.filter(node => lineOf(node) <= line).pop() ?? items[0];
    if (item) item.scrollIntoView({ block: "start" });
  }, [view, key]);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field || !active) return;
    if (active.caret >= 0) {
      field.focus({ preventScroll: true });
      field.setSelectionRange(active.caret, active.selectionEnd ?? active.caret, active.backward ? "backward" : "forward");
      if (field.offsetHeight < (root.current?.clientHeight ?? 0)) field.scrollIntoView({ block: "nearest" });
    }
  }, [active]);

  const follow = useCallback((href: string) => {
    if (/^https?:\/\//i.test(href)) {
      void openAppLink(href).catch(error => workspace.reportError(error));
      return;
    }
    const target = markdownTarget(path, href);
    if (!target) {
      workspace.reportError("Invalid or unsupported project link: " + href);
      return;
    }
    setBlock(null);
    const tabId = useEditor.getState().openFile(target.path, { group: groupId });
    setView({ key: project + "\0" + tabId + "\0" + target.path, live: view.live, heading: target.heading });
  }, [project, groupId, path, view.live, workspace, setView]);

  function extent(node: HTMLElement | undefined): TextSpan {
    if (!model) return { start: 0, end: 0 };
    const first = node ? lineOf(node) : model.getLineCount();
    const last = node ? first + Number(node.dataset.mdEnd) - Number(node.dataset.mdStart) : first;
    const start = node ? model.getValueLengthInRange(new monaco.Range(1, 1, first, 1), monaco.editor.EndOfLinePreference.LF) : source.lastIndexOf("\n") + 1;
    const end = node ? model.getValueLengthInRange(new monaco.Range(1, 1, last, model.getLineMaxColumn(last)), monaco.editor.EndOfLinePreference.LF) : source.length;
    return { start, end };
  }

  function select(anchor: number, focus: number, span?: TextSpan) {
    if (!view.live || !model || model.isDisposed()) return;
    const next = selectionWindow(source, anchor, focus, span);
    model.pushStackElement();
    if (folded.size) {
      const first = source.slice(0, next.start).split("\n").length;
      const last = first + source.slice(next.start, next.end).split("\n").length - 1;
      setFolded(moveFolds(folded, first, last, 0));
    }
    setBlock({ ...next, view });
  }

  function edit(node: HTMLElement | undefined, atEnd = false) {
    const span = extent(node);
    const pos = atEnd ? span.end : span.start;
    select(pos, pos, span);
  }

  function pointInSource(node: Node, offset: number, edge?: "start" | "end") {
    const element = node instanceof Element ? node : node.parentElement;
    const item = element?.closest<HTMLElement>("[data-md-start]");
    if (!item || !root.current?.contains(item)) return null;
    const span = extent(item);
    if (node.nodeType !== Node.TEXT_NODE) return { span, pos: offset ? span.end : span.start };
    const run = element?.closest<HTMLElement>("[data-md-text]");
    const prefix = item.closest("[data-offset]") ? active?.end ?? 0 : 0;
    const hint = run ? prefix + Number(run.dataset.mdText) : undefined;
    const text = node.textContent ?? "";
    let pos = textOffset(source, span, text, offset, hint);
    // A whole rendered block includes its Markdown delimiters.
    if (edge) {
      const range = document.createRange();
      range.selectNodeContents(item);
      if (edge === "start") range.setEnd(node, offset);
      else range.setStart(node, offset);
      if (!range.toString().length) pos = span[edge];
    }
    return { span, pos };
  }

  function change(text: string, advance = false, join?: "before" | "after") {
    if (!active || !model || model.isDisposed()) return;
    const first = join === "before" ? startLine - 1 : startLine;
    const last = join === "after" ? endLine + 1 : endLine;
    const start = join === "before" ? active.start - model.getLineLength(first) - 1 : active.start;
    const stop = join === "after" ? active.end + model.getLineLength(last) + 1 : active.end;
    const range = new monaco.Range(first, 1, last, model.getLineMaxColumn(last));
    if (model.getValueInRange(range, monaco.editor.EndOfLinePreference.LF) !== source.slice(start, stop)) return;
    const caret = join === "before" ? active.start - start - 1 : join === "after" ? value.length : -1;
    if (join === "before") text = source.slice(start, active.start - 1) + text;
    if (join === "after") text += source.slice(active.end + 1, stop);
    writing.current = true;
    try {
      if (join) model.pushStackElement();
      model.pushEditOperations([], [{ range, text }], () => null);
      const delta = text.split("\n").length - (last - first + 1);
      if (delta && folded.size) setFolded(moveFolds(folded, first, last, delta));
      setSource(source.slice(0, start) + text + source.slice(stop));
      const end = start + text.length;
      if (advance || join) model.pushStackElement();
      setBlock({ start: advance ? end : start, caret: advance ? 0 : caret, end, view });
    } finally {
      writing.current = false;
    }
  }

  return (
    <div
      id={id}
      data-text-find=""
      ref={root}
      tabIndex={0}
      className={cn("min-h-0 flex-1 overflow-auto p-6 select-text", view.live && "[&_[data-md-start]]:cursor-text")}
      onScroll={event => {
        const pane = event.currentTarget;
        const top = pane.getBoundingClientRect().top + 24;
        const items = blocks(pane);
        let low = 0;
        let high = items.length;
        while (low < high) {
          const mid = (low + high) >> 1;
          if (items[mid].getBoundingClientRect().bottom <= top) low = mid + 1;
          else high = mid;
        }
        const item = items[low] ?? items.at(-1);
        if (item) readingPosition.current = { path: key, line: pane.scrollTop === 0 ? 1 : lineOf(item) };
      }}
      onMouseDownCapture={event => {
        suppressClick.current = false;
        draggingField.current = event.target === input.current;
      }}
      onMouseUp={event => {
        if (!view.live || event.button !== 0) return;
        const field = input.current;
        const selection = window.getSelection();
        if (active && field && draggingField.current) {
          draggingField.current = false;
          const rect = field.getBoundingClientRect();
          if (event.clientY >= rect.top && event.clientY <= rect.bottom) return;
          const hit = document.caretRangeFromPoint(event.clientX, event.clientY);
          const end = hit && pointInSource(hit.startContainer, hit.startOffset, event.clientY < rect.top ? "start" : "end");
          if (!end || end.span.start === active.start) return;
          const anchor = active.start + (field.selectionDirection === "backward" ? field.selectionEnd : field.selectionStart);
          select(anchor, end.pos, { start: Math.min(active.start, end.span.start), end: Math.max(active.end, end.span.end) });
        } else {
          if (!selection?.rangeCount || selection.isCollapsed) return;
          const range = selection.getRangeAt(0);
          const left = pointInSource(range.startContainer, range.startOffset, "start");
          const right = pointInSource(range.endContainer, range.endOffset, "end");
          if (!left || !right || right.pos <= left.pos) return;
          const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
          selection.removeAllRanges();
          select(backward ? right.pos : left.pos, backward ? left.pos : right.pos, { start: left.span.start, end: right.span.end });
        }
        suppressClick.current = true;
      }}
      onClickCapture={event => {
        if (suppressClick.current && event.detail > 0) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onClick={event => {
        const target = event.target as HTMLElement;
        if (!view.live || target.closest("a,textarea,summary,button") || window.getSelection()?.type === "Range") return;
        const node = target.closest<HTMLElement>("[data-md-start]");
        if (!node) {
          if (active) setBlock(null);
          else edit(blocks(event.currentTarget).pop(), true);
          return;
        }
        const point = document.caretRangeFromPoint(event.clientX, event.clientY);
        const hit = point && pointInSource(point.startContainer, point.startOffset);
        if (!hit) return edit(node);
        if (event.shiftKey && active && input.current) {
          const field = input.current;
          const anchor = active.start + (field.selectionDirection === "backward" ? field.selectionEnd : field.selectionStart);
          select(anchor, hit.pos, { start: Math.min(active.start, hit.span.start), end: Math.max(active.end, hit.span.end) });
        } else select(hit.pos, hit.pos, hit.span);
      }}
      onKeyDown={event => {
        if (!view.live || !model) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
          event.preventDefault();
          event.stopPropagation();
          select(0, source.length);
        } else if ((event.ctrlKey || event.metaKey) && /^(z|y)$/i.test(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          root.current?.focus({ preventScroll: true });
          if (event.shiftKey || event.key.toLowerCase() === "y") void model.redo();
          else void model.undo();
        } else if (event.target === event.currentTarget && event.key === "Enter") {
          event.preventDefault();
          const top = event.currentTarget.getBoundingClientRect().top + 24;
          edit(blocks(event.currentTarget).find(node => node.getBoundingClientRect().bottom > top));
        }
      }}
    >
      <div id={id + "-body"} className="mx-auto max-w-4xl text-sm leading-6 text-zinc-200">
        <MarkdownFolds.Provider value={prefixFolds}>
          <Rendered id={"markdown-content-" + groupId} editorSection={MarkdownSection} source={before} onOpenUrl={follow} />
        </MarkdownFolds.Provider>
        {active ? (
          <textarea
            id={id + "-edit"}
            ref={input}
            aria-label="Edit Markdown block"
            data-md-start={startLine}
            data-md-end={endLine}
            rows={1}
            className="my-2 block w-full resize-none border-0 bg-transparent p-0 leading-6 text-zinc-100 outline-none [field-sizing:content]"
            value={value}
            onChange={event => {
              change(event.currentTarget.value);
              if (active.selectionEnd !== undefined && active.selectionEnd > active.caret) model?.pushStackElement();
            }}
            onBlur={() => { if (model && !model.isDisposed()) model.pushStackElement(); }}
            onKeyDown={event => {
              const field = event.currentTarget;
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
                event.preventDefault();
                setBlock(null);
                root.current?.focus({ preventScroll: true });
              } else if (event.shiftKey) {
                const backward = field.selectionDirection === "backward";
                const anchor = active.start + (backward ? field.selectionEnd : field.selectionStart);
                const focus = active.start + (backward ? field.selectionStart : field.selectionEnd);
                const next = extendSelection(source, active, focus, event.key, event.ctrlKey || event.metaKey);
                if (next !== null) {
                  event.preventDefault();
                  select(anchor, next, active);
                }
              } else if (field.selectionStart === field.selectionEnd && root.current) {
                const atEnd = field.selectionEnd === value.length;
                if (event.key === "Backspace" && field.selectionStart === 0 && active.start > 0) {
                  event.preventDefault();
                  change(value, false, "before");
                  return;
                }
                if (event.key === "Delete" && atEnd && active.end < source.length) {
                  event.preventDefault();
                  change(value, false, "after");
                  return;
                }
                if (event.key === "Enter" && atEnd && value.endsWith("\n") && !/^\s*(```|~~~)/.test(value)) {
                  event.preventDefault();
                  change(value + "\n", true);
                  return;
                }
                const prev = (event.key === "ArrowUp" || event.key === "ArrowLeft") && field.selectionStart === 0;
                const next = (event.key === "ArrowDown" || event.key === "ArrowRight") && atEnd;
                if (!prev && !next) return;
                const items = blocks(root.current);
                const neighbor = items[items.indexOf(field) + (prev ? -1 : 1)];
                if (neighbor) {
                  event.preventDefault();
                  edit(neighbor, prev);
                }
              }
            }}
          />
        ) : null}
        <div id={id + "-tail"} data-offset={endLine - 1}>
          <MarkdownFolds.Provider value={suffixFolds}>
            <Rendered id={id + "-after"} editorSection={MarkdownSection} source={after} onOpenUrl={follow} />
          </MarkdownFolds.Provider>
        </div>
      </div>
    </div>
  );
}
