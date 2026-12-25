import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isShortcutCapture } from "../../lib/commands";
import {
  CLOSE_TERMINAL_FIND,
  CLOSE_TEXT_FIND,
  clearMatches,
  findAction,
  findRanges,
  markRelative,
  paintMatches,
  restoreRelative,
  revealRange,
  visibleRoot,
} from "../../lib/text-find";
import { transcriptFindHost } from "../../lib/transcript-find";
import { FindBar } from "./FindBar";

function revealMatchRow(range: Range | undefined) {
  const node = range?.startContainer;
  const element = node instanceof Element ? node : node?.parentElement;
  element?.closest<HTMLElement>("[data-transcript-row]")?.scrollIntoView({ block: "nearest" });
}

/** Ctrl+F inside a `[data-text-find]` panel. The editor and terminal handle their own find. */
export function TextFind() {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [index, setIndex] = useState(0);
  const [count, setCount] = useState(0);
  const rootRef = useRef<HTMLElement | null>(null);
  const queryRef = useRef("");
  const caseRef = useRef(false);
  const indexRef = useRef(0);
  const matchedRows = useRef<number[]>([]);
  const rangesRef = useRef<Range[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastRoot = useRef<HTMLElement | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  rootRef.current = root;
  queryRef.current = query;
  caseRef.current = caseSensitive;
  indexRef.current = index;

  const research = useCallback((keepIndex: boolean, reveal: boolean) => {
    const current = rootRef.current;
    if (!current) return;
    const text = queryRef.current;
    matchedRows.current = [];
    if (!text) {
      rangesRef.current = [];
      clearMatches();
      indexRef.current = 0;
      setCount(0);
      setIndex(0);
      return;
    }
    const host = transcriptFindHost(current);
    if (host && text) {
      const rows = host.matchRows(text, caseRef.current);
      if (host.virtualRows) {
        matchedRows.current = rows;
        const next = keepIndex && rows.length ? Math.min(indexRef.current, rows.length - 1) : 0;
        indexRef.current = next;
        setCount(rows.length);
        setIndex(next);
        if (reveal && rows.length) host.revealRow(rows[next]);
        const ranges = findRanges(current, text, caseRef.current);
        rangesRef.current = ranges;
        const selected = ranges.findIndex(range =>
          range.startContainer.parentElement?.closest<HTMLElement>("[data-transcript-row]")?.dataset.transcriptRow === String(rows[next]));
        paintMatches(ranges, selected);
        return;
      }
      if (rows.length > 0) host.revealRow(rows[Math.min(indexRef.current, rows.length - 1)] ?? rows[0]);
    }
    const ranges = findRanges(current, text, caseRef.current);
    rangesRef.current = ranges;
    const next = ranges.length === 0 ? 0 : keepIndex ? Math.min(indexRef.current, ranges.length - 1) : 0;
    indexRef.current = next;
    setCount(ranges.length);
    setIndex(next);
    paintMatches(ranges, ranges.length ? next : -1);
    if (host && ranges[next]) revealMatchRow(ranges[next]);
    if (reveal && ranges[next]) revealRange(ranges[next]);
  }, []);

  const close = useCallback(() => {
    const current = rootRef.current;
    if (!current) return;
    restoreRelative(current);
    clearMatches();
    rangesRef.current = [];
    rootRef.current = null;
    setRoot(null);
    setCount(0);
    setIndex(0);
    indexRef.current = 0;
    const back = previousFocus.current;
    previousFocus.current = null;
    if (back?.isConnected) back.focus();
  }, []);

  const open = useCallback((next: HTMLElement) => {
    window.dispatchEvent(new Event(CLOSE_TERMINAL_FIND));
    const current = rootRef.current;
    if (current && current !== next) restoreRelative(current);
    if (!current) {
      const active = document.activeElement;
      previousFocus.current = active instanceof HTMLElement ? active : null;
    }
    markRelative(next);
    rootRef.current = next;
    setRoot(next);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, []);

  const step = useCallback((delta: number) => {
    const current = rootRef.current;
    const host = current ? transcriptFindHost(current) : null;
    if (host?.virtualRows && matchedRows.current.length) {
      const length = matchedRows.current.length;
      indexRef.current = (indexRef.current + delta + length) % length;
      research(true, true);
      return;
    }
    const ranges = rangesRef.current;
    if (ranges.length === 0) {
      research(true, true);
      return;
    }
    const next = (indexRef.current + delta + ranges.length) % ranges.length;
    indexRef.current = next;
    setIndex(next);
    paintMatches(ranges, next);
    const range = ranges[next];
    if (host && range) revealMatchRow(range);
    if (range) revealRange(range);
  }, [research]);

  // DOM find needs all panel rows until the find bar closes.
  useEffect(() => {
    if (!root) return;
    const notify = () => { root.dispatchEvent(new Event("ce-ade-panel-find")); };
    notify();
    return notify;
  }, [root]);

  useEffect(() => {
    if (!root) return;
    research(false, true);
  }, [root, query, caseSensitive, research]);

  useEffect(() => {
    if (!root) return;
    let timer = 0;
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => research(true, false), 80);
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [root, research]);

  useEffect(() => {
    window.addEventListener(CLOSE_TEXT_FIND, close);
    return () => window.removeEventListener(CLOSE_TEXT_FIND, close);
  }, [close]);

  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".xterm, .monaco-editor, [data-find-owner], [data-find-bar]")) return;
      const next = target.closest<HTMLElement>("[data-text-find]");
      if (next) lastRoot.current = next;
    };
    const onKey = (event: KeyboardEvent) => {
      if (isShortcutCapture()) return;
      const action = findAction(event);
      if (!action) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const modal = target.closest("[aria-modal='true']");
      if (!modal && document.querySelector("[aria-modal='true']")) return;

      const bar = target.closest("[data-find-bar]");
      if (bar) {
        if (action === "open") {
          event.preventDefault();
          event.stopPropagation();
          const input = bar.querySelector("input");
          if (input instanceof HTMLInputElement) {
            input.focus();
            input.select();
          }
        }
        return;
      }
      const currentRoot = target.closest<HTMLElement>("[data-text-find]");
      const recentRoot = !modal && visibleRoot(lastRoot.current) ? lastRoot.current : null;
      if (event.defaultPrevented && (action !== "open" || (!currentRoot && !recentRoot))) return;
      const codeEditor = target.closest<HTMLElement>(".monaco-editor");
      if ((codeEditor && visibleRoot(codeEditor)) || target.closest(".xterm")) return;

      if (action === "open") {
        const owner = target.closest<HTMLElement>("[data-find-owner]");
        if (owner) {
          const input = owner.querySelector("[data-find-input]");
          if (input instanceof HTMLInputElement) {
            event.preventDefault();
            event.stopPropagation();
            input.focus();
            input.select();
            return;
          }
        }
        const next = currentRoot ?? recentRoot;
        if (!next || (modal && !modal.contains(next))) return;
        event.preventDefault();
        event.stopPropagation();
        open(next);
        return;
      }

      if (!rootRef.current?.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      step(action === "previous" ? -1 : 1);
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, step]);

  if (!root) return null;
  return createPortal(
    <FindBar
      id="text-find"
      query={query}
      count={count}
      index={index}
      caseSensitive={caseSensitive}
      inputRef={inputRef}
      onQuery={setQuery}
      onCase={() => setCaseSensitive((current) => !current)}
      onPrevious={() => step(-1)}
      onNext={() => step(1)}
      onClose={close}
    />,
    root,
  );
}
