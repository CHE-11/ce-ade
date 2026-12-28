import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { findHeading } from "@/lib/markdown-links";
import { mapPreviewPoint, mapPreviewRange } from "@/lib/markdown-preview-selection";
import { extendSelection, selectionWindow, type TextSpan } from "@/lib/markdown-selection";
import type { VaultNote } from "@/lib/knowledge-index";
import { knowledgeSelectionChanged, registerKnowledgeEditor, type KnowledgeEditorHandle } from "@/lib/knowledge-editors";
import { SLASH_COMMANDS } from "@/lib/knowledge-templates";
import { toggleTaskLine } from "@/lib/knowledge-wiki";
import { useWikiPicker } from "./WikiPicker";
import { KnowledgeMarkdown } from "./KnowledgeMarkdown";
import { MarkdownFolds } from "../Editor/MarkdownSection";

type Props = {
  id: string;
  paneId: string;
  path: string;
  text: string;
  notes: VaultNote[];
  heading?: string;
  showFrontmatter: boolean;
  showUnresolvedLinks: boolean;
  foldHeadings: boolean;
  hoverPreview?: boolean;
  onChange: (text: string) => void;
  onOpenUrl: (href: string) => void;
  onOpenPath: (path: string, heading?: string) => void;
  onCreateNote: (name: string) => void;
  onHoverNote?: (note: VaultNote | null, x: number, y: number, open?: boolean) => void;
  onHoverTag?: (tag: string | null, x: number, y: number, open?: boolean) => void;
  onInsertTemplate?: () => void;
};

type Block = TextSpan & { caret: number; selectionEnd?: number; backward?: boolean };

function blocks(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-md-start]:not([data-md-body][hidden] *)"));
}

function lineOf(element: HTMLElement) {
  return Number(element.dataset.mdStart) + Number(element.closest<HTMLElement>("[data-offset]")?.dataset.offset ?? 0);
}

function lineStart(source: string, line: number) {
  let index = 0;
  for (let current = 1; current < line; current += 1) {
    const next = source.indexOf("\n", index);
    if (next < 0) return source.length;
    index = next + 1;
  }
  return index;
}

function lineEnd(source: string, line: number) {
  const start = lineStart(source, line);
  const next = source.indexOf("\n", start);
  return next < 0 ? source.length : next;
}

export function KnowledgeLivePreview({ id, paneId, path, text, notes, heading, showFrontmatter, showUnresolvedLinks, foldHeadings, hoverPreview = true, onChange, onOpenUrl, onOpenPath, onCreateNote, onHoverNote, onHoverTag, onInsertTemplate }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const suppressClick = useRef(false);
  const draggingField = useRef(false);
  const fromPreview = useRef(false);
  const finishSelection = useRef<(event: MouseEvent) => void>(() => {});
  const [block, setBlock] = useState<Block | null>(null);
  const [slash, setSlash] = useState(false);
  const [folded, setFolded] = useState<ReadonlySet<number>>(() => new Set());
  const history = useRef<string[]>([]);
  const future = useRef<string[]>([]);
  const active = block;
  const before = active ? text.slice(0, active.start) : text;
  const after = active ? text.slice(active.end) : "";
  const value = active ? text.slice(active.start, active.end) : "";
  const picker = useWikiPicker(id, input, value, (next, caret) => change(next, false, undefined, caret));
  const startLine = active ? before.split("\n").length : 1;
  const endLine = startLine + value.split("\n").length - 1;

  const toggle = useCallback((line: number) => {
    setBlock(null);
    setFolded(current => {
      const next = new Set(current);
      if (!next.delete(line)) next.add(line);
      return next;
    });
  }, []);

  const prefixFolds = useMemo(() => foldHeadings ? { id, folded, toggle, offset: 0, continues: Boolean(active) } : null, [id, folded, toggle, active, foldHeadings]);
  const suffixFolds = useMemo(() => foldHeadings ? { id, folded, toggle, offset: endLine - 1, continues: false } : null, [id, folded, toggle, endLine, foldHeadings]);

  useLayoutEffect(() => {
    if (!heading || !root.current) return;
    const headings = Array.from(root.current.querySelectorAll<HTMLElement>(":is(h1,h2,h3,h4,h5,h6):not([data-toc-title])"));
    findHeading(headings, heading)?.scrollIntoView({ block: "start" });
  }, [heading, text]);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field || !active) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(active.caret, active.selectionEnd ?? active.caret, active.backward ? "backward" : "forward");
  }, [active]);

  useEffect(knowledgeSelectionChanged, [active]);

  function extent(node: HTMLElement | undefined): TextSpan {
    if (!node) return { start: text.lastIndexOf("\n") + 1, end: text.length };
    const first = lineOf(node);
    const last = first + Number(node.dataset.mdEnd) - Number(node.dataset.mdStart);
    return { start: lineStart(text, first), end: lineEnd(text, last) };
  }

  function select(anchor: number, focus: number, span?: TextSpan) {
    setBlock(selectionWindow(text, anchor, focus, span));
  }

  function edit(node: HTMLElement | undefined, atEnd = false) {
    const span = extent(node);
    const pos = atEnd ? span.end : span.start;
    select(pos, pos, span);
  }

  function pointInSource(node: Node, offset: number, edge?: "start" | "end") {
    return root.current ? mapPreviewPoint(root.current, text, node, offset, extent, active?.end ?? 0, edge) : null;
  }

  finishSelection.current = event => {
    if (event.button !== 0) return;
    if (!fromPreview.current && event.target instanceof Element && event.target.closest("[data-knowledge-image]")) return;
    const pane = root.current;
    if (!pane || (!fromPreview.current && !(event.target instanceof Node && pane.contains(event.target)))) return;
    fromPreview.current = false;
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
      if (!pane.contains(selection.anchorNode) && !pane.contains(selection.focusNode)) return;
      const range = selection.getRangeAt(0);
      const mapped = mapPreviewRange(pane, text, range, extent, active?.end ?? 0);
      if (!mapped) return;
      const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
      selection.removeAllRanges();
      select(backward ? mapped.right.pos : mapped.left.pos, backward ? mapped.left.pos : mapped.right.pos, { start: mapped.left.span.start, end: mapped.right.span.end });
    }
    suppressClick.current = true;
  };

  useEffect(() => {
    const onUp = (event: MouseEvent) => finishSelection.current(event);
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, []);

  function commit(next: string) {
    history.current.push(text);
    future.current = [];
    onChange(next);
  }

  const surface = useRef<Omit<KnowledgeEditorHandle, "path">>(null!);
  surface.current = {
    focused: () => Boolean(input.current && document.activeElement === input.current),
    selection: () => {
      const field = input.current;
      if (!active || !field || field.selectionStart === field.selectionEnd) return null;
      return { start: active.start + field.selectionStart, end: active.start + field.selectionEnd };
    },
    caret: () => active && input.current ? active.start + input.current.selectionEnd : null,
    replaceRange: (range, next) => {
      if (document.activeElement === input.current) root.current?.focus({ preventScroll: true });
      setSlash(false);
      setBlock(null);
      commit(text.slice(0, range.start) + next + text.slice(range.end));
    },
  };
  useEffect(() => registerKnowledgeEditor(paneId, {
    path,
    focused: () => surface.current.focused(),
    selection: () => surface.current.selection(),
    caret: () => surface.current.caret(),
    replaceRange: (range, next) => surface.current.replaceRange(range, next),
  }), [paneId, path]);

  function change(nextValue: string, advance = false, join?: "before" | "after", position = -1) {
    if (!active) return;
    const first = join === "before" ? startLine - 1 : startLine;
    const last = join === "after" ? endLine + 1 : endLine;
    const start = lineStart(text, first);
    const stop = lineEnd(text, last);
    let next = nextValue;
    if (join === "before") next = text.slice(start, active.start - 1) + nextValue;
    if (join === "after") next = nextValue + text.slice(active.end + 1, stop);
    const caret = join === "before" ? active.start - start - 1 : join === "after" ? value.length : position;
    commit(text.slice(0, start) + next + text.slice(stop));
    const end = start + next.length;
    setBlock({ start: advance ? end : start, caret: advance ? 0 : caret, end });
  }

  const render = (source: string, key: string, documentStart: boolean) => (
    <KnowledgeMarkdown
      id={key}
      path={path}
      text={source}
      draft={text}
      notes={notes}
      showFrontmatter={showFrontmatter}
      showUnresolvedLinks={showUnresolvedLinks}
      documentStart={documentStart}
      finishEdit={active && documentStart ? () => setBlock(null) : undefined}
      hoverPreview={hoverPreview}
      onOpenUrl={onOpenUrl}
      onOpenPath={onOpenPath}
      onCreateNote={onCreateNote}
      onToggleTask={line => onChange(toggleTaskLine(text, line))}
      onEditImage={(start, end, replacement) => {
        const offset = documentStart ? 0 : active?.end ?? 0;
        if (!replacement) root.current?.focus({ preventScroll: true });
        surface.current.replaceRange({ start: offset + start, end: offset + end }, replacement);
      }}
      onHoverNote={onHoverNote}
      onHoverTag={onHoverTag}
    />
  );

  return (
    <div
      id={id}
      ref={root}
      data-live-note=""
      tabIndex={0}
      className="min-h-0 flex-1 overflow-auto px-6 py-4 select-text outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-500 [&_[data-md-start]]:cursor-text"
      onMouseDownCapture={event => {
        suppressClick.current = false;
        fromPreview.current = !(event.target instanceof Element && event.target.closest("[data-knowledge-image]"));
        draggingField.current = event.target === input.current;
      }}
      onClickCapture={event => {
        if (suppressClick.current && event.detail > 0) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onClick={event => {
        const target = event.target as HTMLElement;
        if (target.closest("a,textarea,summary,button,nav") || window.getSelection()?.type === "Range") return;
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
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
          event.preventDefault();
          select(0, text.length);
        } else if ((event.ctrlKey || event.metaKey) && /^(z|y)$/i.test(event.key)) {
          event.preventDefault();
          const redo = event.shiftKey || event.key.toLowerCase() === "y";
          const stack = redo ? future.current : history.current;
          const next = stack.pop();
          if (next === undefined) return;
          (redo ? history.current : future.current).push(text);
          setBlock(null);
          onChange(next);
        }
      }}
    >
      <div id={id + "-body"} className="text-zinc-200">
        <MarkdownFolds.Provider value={prefixFolds}>
          {render(before, id + "-before", true)}
        </MarkdownFolds.Provider>
        {active ? (
          <textarea
            id={id + "-edit"}
            ref={input}
            {...picker.attributes}
            aria-label="Edit Markdown block"
            data-md-start={startLine}
            data-md-end={endLine}
            rows={1}
            className={cn(
              "block w-full resize-none border-0 bg-transparent p-0 outline-none [field-sizing:content]",
              before.trim() && (/\n[ \t]*\n$/.test(before) ? "mt-[1lh]" : "mt-2"),
              after.trim() && (/^\n[ \t]*\n/.test(after) ? "mb-[1lh]" : "mb-2"),
            )}
            value={value}
            onSelect={knowledgeSelectionChanged}
            onChange={event => {
              const next = event.currentTarget.value;
              setSlash(/^\/[^\n]*$/.test(next.trim()));
              change(next, false, undefined, event.currentTarget.selectionStart);
              picker.update(event.currentTarget);
            }}
            onKeyDown={event => {
              const field = event.currentTarget;
              if (event.nativeEvent.isComposing || picker.keyDown(event)) return;
              if (slash && event.key === "Escape") {
                event.preventDefault();
                setSlash(false);
                return;
              }
              if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
                event.preventDefault();
                setBlock(null);
                root.current?.focus({ preventScroll: true });
              } else if (event.shiftKey) {
                const backward = field.selectionDirection === "backward";
                const anchor = active.start + (backward ? field.selectionEnd : field.selectionStart);
                const focus = active.start + (backward ? field.selectionStart : field.selectionEnd);
                const next = extendSelection(text, active, focus, event.key, event.ctrlKey || event.metaKey);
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
                if (event.key === "Delete" && atEnd && active.end < text.length) {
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
        {active && picker.popup}
        {slash && active && (
          <div id={id + "-slash"} className="mb-2 rounded border border-zinc-700 bg-zinc-900 py-1">
            {SLASH_COMMANDS.filter(command => command.label.toLowerCase().includes(value.replace(/^\//, "").toLowerCase()) || command.id.includes(value.replace(/^\//, "").toLowerCase())).map(command => (
              <button
                id={id + "-slash-" + command.id}
                key={command.id}
                type="button"
                className="block w-full px-3 py-1 text-left text-xs text-zinc-200 hover:bg-zinc-800"
                onClick={() => {
                  setSlash(false);
                  if (command.id === "template") {
                    change("");
                    onInsertTemplate?.();
                  } else change(command.insert);
                }}
              >
                {command.label}
              </button>
            ))}
          </div>
        )}
        <div id={id + "-tail"} data-offset={endLine - 1}>
          <MarkdownFolds.Provider value={suffixFolds}>
            {after ? render(after, id + "-after", false) : null}
          </MarkdownFolds.Provider>
        </div>
      </div>
    </div>
  );
}
