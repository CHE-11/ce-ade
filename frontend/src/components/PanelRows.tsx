import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { observeResize } from "../lib/observe-resize";
import { buildLayout, rowOffset, visibleRange } from "../lib/transcript-layout";

// Keep one position per panel instance. Changing projects starts at the top.
export function usePanelScroll(project: string | null) {
  const saved = useRef({ project, top: 0 });
  return useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    if (saved.current.project !== project) saved.current = { project, top: 0 };
    element.scrollTop = saved.current.top;
    const remember = () => { saved.current.top = element.scrollTop; };
    element.addEventListener("scroll", remember, { passive: true });
    return () => element.removeEventListener("scroll", remember);
  }, [project]);
}

type Props<T> = {
  items: readonly T[];
  height: string;
  units?: (item: T) => number;
  pinned?: number;
  children: (item: T) => ReactNode;
};

// Keep a section's headers and actions outside its scrolling row window.
// Compound tasks consume one unit for the task and one per dependency.
export function PanelRows<T>(props: Props<T>) {
  if (props.items.length <= 80) return props.items.map(props.children);
  return <WindowedRows {...props} />;
}

function WindowedRows<T>({ items, height, units, children, pinned = -1 }: Props<T>) {
  const host = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const layout = useMemo(() => units ? buildLayout(items.length, i => units(items[i]), 0) : null, [items, units]);
  const total = layout ? rowOffset(layout, items.length) : items.length;
  const [view, setView] = useState({ top: 0, size: 32 });
  const [finding, setFinding] = useState(false);

  useLayoutEffect(() => {
    const section = host.current!;
    const scroller = section.closest<HTMLElement>("[data-panel-scroll]")!;
    const panel = section.closest<HTMLElement>("[data-text-find]");
    const probe = ruler.current!;
    let offset = 0, unit = 0, size = 0;
    const scroll = () => {
      if (!unit || !size || finding) return;
      // Offscreen sections keep a stable window while other sections scroll.
      const top = Math.min(total, Math.max(-size, Math.floor((scroller.scrollTop - offset) / unit)));
      setView(prev => prev.top === top && prev.size === size ? prev : { top, size });
    };
    const measure = () => {
      unit = probe.getBoundingClientRect().height;
      offset = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      size = unit ? Math.ceil(scroller.clientHeight / unit) + 1 : 0;
      scroll();
    };
    const find = () => setFinding(Boolean(panel?.querySelector("[data-find-bar]")));
    find();
    measure();
    const stopSize = observeResize(scroller, measure);
    const stopHeight = observeResize(probe, measure);
    scroller.addEventListener("scroll", scroll, { passive: true });
    panel?.addEventListener("ce-ade-panel-find", find);
    return () => {
      stopSize();
      stopHeight();
      scroller.removeEventListener("scroll", scroll);
      panel?.removeEventListener("ce-ade-panel-find", find);
    };
  }, [total, height, children, finding]);

  const { start, end } = finding
    ? { start: 0, end: items.length }
    : view.top >= total || view.top + view.size <= 0
      ? { start: 0, end: 0 }
      : layout ? visibleRange(layout, view.top, view.size, 10)
      : { start: Math.max(0, view.top - 10), end: Math.min(total, view.top + view.size + 10) };
  const offset = (index: number) => layout ? rowOffset(layout, index) : index;
  let padTop = offset(start);
  let padBottom = total - offset(end);
  const rows = items.slice(start, end).map(children);
  // Keep an inline editor in the same keyed sibling list, even when a scroll
  // jumps thousands of rows. Only the editor and the viewport need mounting.
  if (pinned >= 0 && pinned < items.length && (pinned < start || pinned >= end)) {
    const before = pinned < start;
    const gap = before ? padTop - offset(pinned + 1) : offset(pinned) - offset(end);
    const spacer = <div key="panel-pin-gap" aria-hidden style={{ height: `calc(${gap} * ${height})` }} />;
    if (before) {
      rows.unshift(children(items[pinned]), spacer);
      padTop = offset(pinned);
    } else {
      rows.push(spacer, children(items[pinned]));
      padBottom = total - offset(pinned + 1);
    }
  }
  return (
    <div ref={host} className="relative">
      <div ref={ruler} aria-hidden className="invisible absolute top-0 w-px" style={{ height }} />
      {padTop > 0 && <div aria-hidden style={{ height: `calc(${padTop} * ${height})` }} />}
      {rows}
      {padBottom > 0 && <div aria-hidden style={{ height: `calc(${padBottom} * ${height})` }} />}
    </div>
  );
}
