import { createContext, memo, useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { listen } from "@tauri-apps/api/event";
import type { FsChanged } from "../../../../types/workbench";
import type { Components, ExtraProps } from "react-markdown";
import type { editor, Position } from "monaco-editor";
import { monaco } from "../../lib/monaco/setup";
import { openAppLink } from "../../lib/open-link";
import { useEditor } from "../../lib/stores/editor";
import type { Workspace } from "../../lib/use-git-ui";
import { cn } from "../../lib/cn";
import { PullRequestMarkdown } from "../Panels/PullRequestsPanel/PullRequestMarkdown";
import { markdownTarget, findHeading } from "../../lib/markdown-links";
import { installMarkdownDrop } from "../../lib/markdown-drop";
import { filePath, isAbsolutePath, isImagePath, projectKey, sameProject } from "../../lib/paths";
import { messageOf } from "../../lib/tree";
import { fileLocation, readBinaryFile } from "../../lib/workbench-client";
import { canEditInPlace, moveFolds } from "../../lib/markdown-sections";
import { mapPreviewPoint, mapPreviewRange, previewBlocks as blocks } from "../../lib/markdown-preview-selection";
import { blockMarkers, extendSelection, selectionWindow, type TextSpan } from "../../lib/markdown-selection";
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
type Frame = { source: string; first: number; last: number; prefix: string; suffix: string };
type Block = TextSpan & { caret: number; selectionEnd?: number; backward?: boolean; view: MarkdownView; frame?: Frame };
const Rendered = memo(PullRequestMarkdown);
const Field = createContext<ReactNode>(null);

function EditorSlot({ node }: ExtraProps) {
  const field = useContext(Field);
  return !node || node.properties["data-md-editor"] ? field : null;
}

function lineOf(element: HTMLElement) {
  return Number(element.dataset.mdStart) + Number(element.closest<HTMLElement>("[data-offset]")?.dataset.offset ?? 0);
}

export function MarkdownPreview({ groupId, project, path, workspace, view, setView, model, readingPosition }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const suppressClick = useRef(false);
  const draggingField = useRef(false);
  const fromPreview = useRef(false);
  const finishSelection = useRef<(event: MouseEvent) => void>(() => {});
  const [source, setSource] = useState(() => model?.getValue(monaco.editor.EndOfLinePreference.LF) ?? "");
  const [block, setBlock] = useState<Block | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<number>>(() => new Set());
  const focusFold = useRef<number | null>(null);
  const revealHeading = useRef<HTMLElement | null>(null);
  const writing = useRef(false);
  const mounted = useRef(false);
  const key = project + "\0" + path;
  const id = "markdown-preview-" + groupId;
  // Navigation restores the complete rendered document before looking up a heading.
  const active = view.live && block?.view === view ? block : null;
  // A single block keeps its original parse tree. Only the slot consumes the
  // changing field; reparse on a line-count change to move later source lines.
  const frame = active?.frame;
  const split = !!active && !frame;
  const before = split ? source.slice(0, active.start) : source;
  const after = split ? source.slice(active.end) : "";
  const value = active ? source.slice(active.start, active.end) : "";
  const startLine = frame?.first ?? (active ? before.split("\n").length : 1);
  const endLine = startLine + value.split("\n").length - 1;
  const editorBlock = useMemo(() => frame && ({
    first: frame.first, last: frame.last, delta: endLine - frame.last, slot: EditorSlot,
  }), [frame, endLine]);
  const prefix = frame?.prefix ?? "", suffix = frame?.suffix ?? "";
  const fieldStart = (active?.start ?? 0) + prefix.length;
  const fieldValue = value.slice(prefix.length, value.length - suffix.length);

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

  // Multi-block selections and structural edits still use the source fragments.
  const prefixFolds = useMemo(() => ({ id, folded, toggle, offset: 0, continues: split }), [id, folded, toggle, split]);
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
    // Read and Live Preview share this scroll container. Only a fresh mount
    // needs the approximate source line from Monaco, not a mode change.
    const restore = !mounted.current;
    mounted.current = true;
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
    if (!restore || readingPosition.current.path !== key || readingPosition.current.line === 1) return;
    const line = readingPosition.current.line;
    const items = blocks(pane);
    const item = items.filter(node => lineOf(node) <= line).pop() ?? items[0];
    if (item) item.scrollIntoView({ block: "start" });
  }, [view, key]);

  useLayoutEffect(() => {
    const field = input.current;
    if (!active) return;
    if (!field) {
      // A previous edit can merge this block into another when parsed again.
      if (active.frame) setBlock({ ...active, frame: undefined });
      return;
    }
    if (active.caret >= 0) {
      field.focus({ preventScroll: true });
      field.setSelectionRange(active.caret - prefix.length, (active.selectionEnd ?? active.caret) - prefix.length,
        active.backward ? "backward" : "forward");
      const pane = root.current?.getBoundingClientRect();
      const rect = field.getBoundingClientRect();
      if (pane && (rect.bottom <= pane.top || rect.top >= pane.bottom)) field.scrollIntoView({ block: "nearest" });
    }
  }, [active, prefix]);

  const location = useMemo(() => fileLocation(project, path), [project, path]);
  // A referenced file can arrive after the Markdown. Share one watcher subscription
  // across the preview and refresh only the affected images, not the live editor.
  const images = useMemo(() => new Set<{ path: string; reload: () => void }>(), [location]);
  useEffect(() => {
    const stop = listen<FsChanged>("fs-changed", ({ payload }) => {
      if (!images.size || !sameProject(payload.project, location.project)) return;
      const changed = new Set(payload.paths.map(projectKey));
      for (const image of images) {
        if (payload.overflow || changed.has(image.path)) image.reload();
      }
    });
    return () => { void stop.then(unlisten => unlisten()); };
  }, [location, images]);

  // Keep local image requests inside the same project boundary as Markdown links.
  const editorImage = useMemo<Components["img"]>(() => function DocumentImage({ node: _node, src, ...props }) {
    const remote = typeof src === "string" && /^https?:\/\//i.test(src);
    const target = !remote && typeof src === "string" && src ? markdownTarget(location.path, src)?.path : undefined;
    const [loaded, setLoaded] = useState<{ path: string; url?: string; error?: string }>();
    useEffect(() => {
      if (!target || !isImagePath(target)) return;
      let latest = 0;
      const reload = async () => {
        const request = ++latest;
        try {
          const data = await readBinaryFile(location.project, target);
          if (!data.mime.startsWith("image/")) throw Error("Unsupported image type");
          if (request === latest) setLoaded({ path: target, url: `data:${data.mime};base64,${data.base64}` });
        } catch (error) {
          if (request === latest) setLoaded({ path: target, error: messageOf(error) });
        }
      };
      const image = { path: projectKey(target), reload };
      images.add(image);
      void reload();
      return () => { latest++; images.delete(image); };
    }, [target]);
    const local = loaded?.path === target ? loaded : undefined;
    return <img {...props} src={remote ? src : local?.url} title={local?.error ?? props.title} className="inline max-w-full" />;
  }, [location, images]);

  const follow = useCallback((href: string) => {
    if (/^https?:\/\//i.test(href)) {
      void openAppLink(href).catch(error => workspace.reportError(error));
      return;
    }
    const target = markdownTarget(location.path, href);
    if (!target) {
      workspace.reportError("Invalid or unsupported project link: " + href);
      return;
    }
    setBlock(null);
    const destination = isAbsolutePath(path) ? filePath(location.project, target.path) : target.path;
    const tabId = useEditor.getState().openFile(destination, { group: groupId });
    setView({ key: project + "\0" + tabId + "\0" + destination, live: view.live, heading: target.heading });
  }, [project, groupId, path, location, view.live, workspace, setView]);

  function extent(node: HTMLElement | undefined): TextSpan {
    if (!model) return { start: 0, end: 0 };
    const first = node ? lineOf(node) : model.getLineCount();
    const last = node ? first + Number(node.dataset.mdEnd) - Number(node.dataset.mdStart) : first;
    const start = node ? model.getValueLengthInRange(new monaco.Range(1, 1, first, 1), monaco.editor.EndOfLinePreference.LF) : source.lastIndexOf("\n") + 1;
    const end = node ? model.getValueLengthInRange(new monaco.Range(1, 1, last, model.getLineMaxColumn(last)), monaco.editor.EndOfLinePreference.LF) : source.length;
    return { start, end };
  }

  function select(anchor: number, focus: number, span?: TextSpan, node?: HTMLElement) {
    if (!view.live || !model || model.isDisposed()) return;
    const next = selectionWindow(source, anchor, focus, span);
    model.pushStackElement();
    const first = source.slice(0, next.start).split("\n").length;
    const text = source.slice(next.start, next.end);
    const last = first + text.split("\n").length - 1;
    let frame: Frame | undefined;
    if (node && canEditInPlace(node.tagName) && lineOf(node) === first) {
      const { prefix, suffix } = blockMarkers(node.tagName, text);
      frame = { source, first, last, prefix, suffix };
      next.caret = Math.max(prefix.length, Math.min(text.length - suffix.length, next.caret));
      next.selectionEnd = Math.max(next.caret, Math.min(text.length - suffix.length, next.selectionEnd));
    }
    if (folded.size && !frame) setFolded(moveFolds(folded, first, last, 0));
    setBlock({ ...next, view, frame });
  }

  function edit(node: HTMLElement | undefined, atEnd = false) {
    const span = extent(node);
    const pos = atEnd ? span.end : span.start;
    select(pos, pos, span, node);
  }

  function pointInSource(node: Node, offset: number, edge?: "start" | "end") {
    return root.current ? mapPreviewPoint(root.current, source, node, offset, extent, edge) : null;
  }

  const locateDrop = useEffectEvent((x: number, y: number) => {
    const pane = root.current;
    if (!model || !pane) return null;
    const hit = document.elementFromPoint(x, y);
    const field = input.current;
    const node = hit?.closest<HTMLElement>("[data-md-start]");
    if (!node) {
      // A gap between rendered blocks is a new paragraph, not part of a heading.
      const next = blocks(pane).find(item => item.getBoundingClientRect().bottom > y);
      pane.focus({ preventScroll: true });
      if (next) return { at: new monaco.Position(lineOf(next), 1), after: "\n\n" };
      const before = !source || source.endsWith("\n\n") ? "" : source.endsWith("\n") ? "\n" : "\n\n";
      return { at: model.getFullModelRange().getEndPosition(), before };
    }
    let offset: number;
    if (field && hit === field) {
      const caret = document.caretPositionFromPoint?.(x, y);
      offset = fieldStart + (caret?.offsetNode === field ? caret.offset : field.selectionStart);
    } else {
      const point = document.caretRangeFromPoint(x, y);
      const mapped = point && !hit?.closest("a,img") && pointInSource(point.startContainer, point.startOffset);
      offset = mapped ? mapped.pos : extent(node).end;
    }
    pane.focus({ preventScroll: true });
    // Parser offsets use LF even if Monaco stores two characters per newline.
    const preceding = source.slice(0, offset);
    return { at: new monaco.Position(preceding.split("\n").length, offset - preceding.lastIndexOf("\n")) };
  });
  const insertDrop = useEffectEvent((at: Position, text: string) => {
    if (!model) return;
    writing.current = true;
    try {
      model.pushStackElement();
      model.pushEditOperations([], [{ range: monaco.Range.fromPositions(at), text }], () => null);
      model.pushStackElement();
      setBlock(null);
      setSource(model.getValue(monaco.editor.EndOfLinePreference.LF));
      const delta = text.split("\n").length - 1;
      if (delta) setFolded(current => moveFolds(current, at.lineNumber, at.lineNumber, delta));
    } finally {
      writing.current = false;
    }
  });
  useLayoutEffect(() => {
    if (!view.live || !model || !root.current) return;
    return installMarkdownDrop(root.current, model, location, locateDrop, insertDrop);
  }, [view.live, model, location]);

  finishSelection.current = event => {
    if (!view.live || event.button !== 0) return;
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
      const anchor = fieldStart + (field.selectionDirection === "backward" ? field.selectionEnd : field.selectionStart);
      select(anchor, end.pos, { start: Math.min(active.start, end.span.start), end: Math.max(active.end, end.span.end) });
    } else {
      if (!selection?.rangeCount || selection.isCollapsed) return;
      if (!pane.contains(selection.anchorNode) && !pane.contains(selection.focusNode)) return;
      const range = selection.getRangeAt(0);
      const mapped = mapPreviewRange(pane, source, range, extent);
      if (!mapped) return;
      const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
      const parent = range.commonAncestorContainer;
      const item = (parent instanceof Element ? parent : parent.parentElement)?.closest<HTMLElement>("[data-md-start]");
      selection.removeAllRanges();
      select(backward ? mapped.right.pos : mapped.left.pos, backward ? mapped.left.pos : mapped.right.pos,
        { start: mapped.left.span.start, end: mapped.right.span.end }, item ?? undefined);
    }
    suppressClick.current = true;
  };

  useEffect(() => {
    const onUp = (event: MouseEvent) => finishSelection.current(event);
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, []);

  function change(text: string, options: { advance?: boolean; join?: "before" | "after"; rawCaret?: number } = {}) {
    if (!active || !model || model.isDisposed()) return;
    const { advance, join, rawCaret } = options;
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
      setBlock({ start: advance ? end : start, caret: advance ? 0 : rawCaret ?? caret, end, view,
        frame: advance || join || rawCaret !== undefined ? undefined : frame });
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
      className={cn("min-h-0 flex-1 overflow-auto p-6 select-text [overflow-anchor:none]", view.live && "[&_[data-md-start]]:cursor-text")}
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
        fromPreview.current = true;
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
          const anchor = fieldStart + (field.selectionDirection === "backward" ? field.selectionEnd : field.selectionStart);
          select(anchor, hit.pos, { start: Math.min(active.start, hit.span.start), end: Math.max(active.end, hit.span.end) });
        } else select(hit.pos, hit.pos, hit.span, node);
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
      <div id={id + "-body"} className="mx-auto max-w-4xl text-sm text-zinc-200">
        <Field.Provider value={active ? (
          <textarea
            id={id + "-edit"}
            ref={input}
            aria-label="Edit Markdown block"
            data-md-start={startLine}
            data-md-end={endLine}
            rows={1}
            className={cn("block w-full field-sizing-content resize-none border-0 bg-transparent p-0 text-inherit caret-sky-400 outline-none",
              "[pre_&]:min-w-full [pre_&]:w-auto [pre_&]:whitespace-pre [pre_&]:text-[0.85em]! [pre_&]:leading-4!", split && "my-2")}
            value={fieldValue}
            onChange={event => {
              change(prefix + event.currentTarget.value + suffix);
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
                const anchor = fieldStart + (backward ? field.selectionEnd : field.selectionStart);
                const focus = fieldStart + (backward ? field.selectionStart : field.selectionEnd);
                const visible = { start: fieldStart, end: fieldStart + fieldValue.length };
                const next = extendSelection(source, visible, focus, event.key, event.ctrlKey || event.metaKey);
                if (next !== null) {
                  event.preventDefault();
                  select(anchor, next, active);
                }
              } else if (field.selectionStart === field.selectionEnd && root.current) {
                const atEnd = field.selectionEnd === fieldValue.length;
                // Crossing into a hidden marker exposes the original Markdown.
                const left = prefix && field.selectionStart === 0 && (event.key === "ArrowLeft" || event.key === "Backspace");
                const right = suffix && atEnd && (event.key === "ArrowRight" || event.key === "Delete");
                if (left || right) {
                  event.preventDefault();
                  const edge = left ? prefix.length : value.length - suffix.length;
                  if (event.key === "Backspace" || event.key === "Delete") {
                    const from = left ? edge - 1 : edge;
                    change(value.slice(0, from) + value.slice(from + 1), { rawCaret: from });
                  } else {
                    const pos = active.start + edge + (left ? -1 : 1);
                    select(pos, pos, active);
                  }
                  return;
                }
                if (event.key === "Backspace" && field.selectionStart === 0 && active.start > 0) {
                  event.preventDefault();
                  change(value, { join: "before" });
                  return;
                }
                if (event.key === "Delete" && atEnd && active.end < source.length) {
                  event.preventDefault();
                  change(value, { join: "after" });
                  return;
                }
                if (event.key === "Enter" && atEnd && value.endsWith("\n") && !/^\s*(```|~~~)/.test(value)) {
                  event.preventDefault();
                  change(value + "\n", { advance: true });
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
        ) : null}>
          <MarkdownFolds.Provider value={prefixFolds}>
            <Rendered id={"markdown-content-" + groupId} editorSection={MarkdownSection} editorBlock={editorBlock}
              source={frame?.source ?? before} onOpenUrl={follow} editorImage={editorImage} />
          </MarkdownFolds.Provider>
          {split ? <EditorSlot /> : null}
        </Field.Provider>
        <div id={id + "-tail"} data-offset={endLine - 1}>
          <MarkdownFolds.Provider value={suffixFolds}>
            <Rendered id={id + "-after"} editorSection={MarkdownSection} source={after} onOpenUrl={follow} editorImage={editorImage} />
          </MarkdownFolds.Provider>
        </div>
      </div>
    </div>
  );
}
