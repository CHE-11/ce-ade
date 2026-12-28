import type { editor } from "monaco-editor";
import { observeResize } from "./observe-resize";

type Side = "source" | "reading";
type Anchor = Record<Side, number>;

// Only keep positions reachable at the top of both panes. The endpoints
// also provide proportional scrolling for notes without usable block markers.
function measure(source: editor.ICodeEditor, reading: HTMLElement) {
  const end = {
    source: source.getScrollHeight() - source.getLayoutInfo().height,
    reading: reading.scrollHeight - reading.clientHeight,
  };
  if (end.source <= 0 || end.reading <= 0) return [];
  const points: Anchor[] = [{ source: 0, reading: 0 }];
  const origin = reading.getBoundingClientRect().top - reading.scrollTop;
  const lines = source.getModel()?.getLineCount() ?? 0;
  for (const block of reading.querySelectorAll<HTMLElement>("[data-md-start]")) {
    // Embedded notes have their own line numbers. Folded blocks have no height.
    if (!block.offsetHeight || block.closest('[id$="-document"]') !== reading.firstElementChild) continue;
    const line = Number(block.dataset.mdStart) + Number(block.closest<HTMLElement>("[data-offset]")?.dataset.offset ?? 0);
    if (!(line >= 1 && line <= lines)) continue;
    const top = source.getTopForLineNumber(line);
    const y = block.getBoundingClientRect().top - origin;
    const previous = points[points.length - 1];
    if (top > previous.source && top < end.source && y > previous.reading && y < end.reading) {
      points.push({ source: top, reading: y });
    }
  }
  points.push(end);
  return points;
}

function interpolate(points: Anchor[], from: Side, to: Side, top: number) {
  let low = 0;
  let high = points.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >>> 1;
    if (points[mid][from] <= top) low = mid;
    else high = mid;
  }
  const a = points[low];
  const b = points[high];
  const fraction = Math.max(0, Math.min(1, (top - a[from]) / (b[from] - a[from])));
  return a[to] + fraction * (b[to] - a[to]);
}

export function syncKnowledgeScroll(source: editor.ICodeEditor, reading: HTMLElement) {
  let points: Anchor[] | undefined;
  let leader: Side = reading.scrollTop > 0 ? "reading" : "source";
  let readingTop = reading.scrollTop;
  let settingSource = false;
  let frame: number | undefined;

  function sync() {
    points ??= measure(source, reading);
    if (!points.length) return;
    if (leader === "source") {
      reading.scrollTop = interpolate(points, "source", "reading", source.getScrollTop());
      // DOM scroll events arrive later, after the webview rounds the position.
      readingTop = reading.scrollTop;
    } else {
      settingSource = true;
      try {
        source.setScrollTop(interpolate(points, "reading", "source", reading.scrollTop));
      } finally {
        settingSource = false;
      }
    }
  }

  function refresh() {
    points = undefined;
    if (frame === undefined) frame = requestAnimationFrame(() => {
      frame = undefined;
      sync();
    });
  }
  function onReadingScroll() {
    if (reading.scrollTop === readingTop) return;
    readingTop = reading.scrollTop;
    leader = "reading";
    sync();
  }
  const scroll = source.onDidScrollChange(event => {
    if (!event.scrollTopChanged || settingSource) return;
    leader = "source";
    sync();
  });
  const edit = source.onDidChangeModelContent(() => { points = undefined; });
  const layout = source.onDidLayoutChange(refresh);
  const size = source.onDidContentSizeChange(refresh);
  const viewport = observeResize(reading, refresh);
  const content = reading.firstElementChild && observeResize(reading.firstElementChild, refresh);
  reading.addEventListener("scroll", onReadingScroll);
  sync();
  return () => {
    scroll.dispose();
    edit.dispose();
    layout.dispose();
    size.dispose();
    viewport();
    content?.();
    reading.removeEventListener("scroll", onReadingScroll);
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}
