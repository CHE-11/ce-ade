import { ArrowLeft, ArrowRight, ExternalLink, RotateCw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { browserAddress, browserLabel, consumeBrowserLocation } from "../../lib/browser-address";
import { browserLayout, browserNavigate, browserOpen, browserOpenExternal, browserReload, releaseBrowser, retainBrowser, type BrowserBounds } from "../../lib/browser-client";
import { useTabDrag } from "../../lib/tab-drag";
import { messageOf } from "../../lib/tree";
import { useEditor, type BrowserEditorTab } from "../../lib/stores/editor";

const HIDDEN: BrowserBounds = { x: 0, y: 0, width: 1, height: 1 };

type Props = {
  tab: BrowserEditorTab;
  active: boolean;
};

function useBrowserCovered(dragging: boolean) {
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    const update = () => {
      const overlay = document.querySelector("[data-covers-browser]") !== null;
      const next = dragging || overlay || document.hidden;
      setCovered((current) => (current === next ? current : next));
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [dragging]);
  return covered;
}

function boundsOf(node: HTMLElement): BrowserBounds | null {
  const rect = node.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return null;
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

export function BrowserTab({ tab, active }: Props) {
  const dragging = useTabDrag() !== null;
  const covered = useBrowserCovered(dragging);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  const [hasFrame, setHasFrame] = useState(false);
  const [draft, setDraft] = useState(tab.url);
  const [focused, setFocused] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [history, setHistory] = useState<{ pages: string[]; index: number }>(() => ({ pages: tab.url ? [tab.url] : [], index: 0 }));
  const fromHistory = useRef(false);
  const visible = active && !covered && Boolean(tab.url);
  const label = browserLabel(tab.key);

  useEffect(() => {
    if (!focused) setDraft(tab.url);
  }, [focused, tab.url]);

  useEffect(() => {
    if (!tab.url) return;
    if (fromHistory.current) {
      fromHistory.current = false;
      return;
    }
    setHistory((current) => {
      if (current.pages[current.index] === tab.url) return current;
      const pages = [...current.pages.slice(0, current.index + 1), tab.url].slice(-50);
      return { pages, index: pages.length - 1 };
    });
  }, [tab.url]);

  useLayoutEffect(() => {
    retainBrowser(label);
    return () => releaseBrowser(label);
  }, [label]);

  useEffect(() => {
    if (!tab.url || !visible || opened.current) return;
    let cancelled = false;
    const load = async () => {
      const bounds = surfaceRef.current ? boundsOf(surfaceRef.current) : null;
      if (!bounds) return;
      try {
        await browserOpen(label, tab.url, bounds);
        if (cancelled) {
          void browserLayout(label, HIDDEN, false);
          return;
        }
        opened.current = true;
        consumeBrowserLocation(tab.key, tab.url);
        const placed = surfaceRef.current ? boundsOf(surfaceRef.current) : null;
        if (placed) void browserLayout(label, placed, true);
        setProblem(null);
      } catch (caught) {
        if (!cancelled) setProblem(messageOf(caught));
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [hasFrame, label, tab.key, tab.url, visible]);

  useEffect(() => {
    if (!tab.url || !opened.current) return;
    if (consumeBrowserLocation(tab.key, tab.url)) return;
    let cancelled = false;
    void browserNavigate(label, tab.url)
      .then(() => {
        if (!cancelled) setProblem(null);
      })
      .catch((caught) => {
        if (!cancelled) setProblem(messageOf(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [label, tab.key, tab.url]);

  useLayoutEffect(() => {
    const node = surfaceRef.current;
    if (!node) return;
    const place = () => {
      const bounds = visible ? boundsOf(node) : null;
      if (bounds) setHasFrame(true);
      if (!opened.current) return;
      if (!bounds) {
        void browserLayout(label, HIDDEN, false);
        return;
      }
      void browserLayout(label, bounds, true);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      void browserLayout(label, HIDDEN, false);
    };
  }, [label, visible]);

  const go = (value: string, record: boolean) => {
    const address = browserAddress(value);
    if (address === null) {
      setProblem("That address cannot be opened.");
      return;
    }
    setProblem(null);
    if (record && address) {
      fromHistory.current = false;
    }
    if (!record) fromHistory.current = true;
    if (!useEditor.getState().setBrowser(tab.id, { url: address })) {
      setProblem("That address cannot be opened.");
    }
  };

  const goHistory = (next: number) => {
    const page = history.pages[next];
    if (!page) return;
    fromHistory.current = true;
    setHistory((current) => ({ ...current, index: next }));
    useEditor.getState().setBrowser(tab.id, { url: page });
  };

  return (
    <div id={`browser-tab-${tab.key}`} className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-900">
      <form
        id={`browser-form-${tab.key}`}
        className="flex h-9 shrink-0 items-center gap-1 border-b border-zinc-800 bg-zinc-950 px-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          go(draft, true);
        }}
      >
        <button
          id={`browser-back-${tab.key}`}
          type="button"
          title="Back"
          aria-label="Back"
          disabled={history.index <= 0}
          onClick={() => goHistory(history.index - 1)}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
        >
          <ArrowLeft id={`browser-back-icon-${tab.key}`} size={14} />
        </button>
        <button
          id={`browser-forward-${tab.key}`}
          type="button"
          title="Forward"
          aria-label="Forward"
          disabled={history.index >= history.pages.length - 1}
          onClick={() => goHistory(history.index + 1)}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
        >
          <ArrowRight id={`browser-forward-icon-${tab.key}`} size={14} />
        </button>
        <button
          id={`browser-reload-${tab.key}`}
          type="button"
          title="Reload"
          aria-label="Reload"
          disabled={!tab.url}
          onClick={() => void browserReload(label)}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
        >
          <RotateCw id={`browser-reload-icon-${tab.key}`} size={14} />
        </button>
        <input
          id={`browser-url-${tab.key}`}
          value={draft}
          placeholder="Enter an address"
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          className="min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-700"
        />
        <button
          id={`browser-external-${tab.key}`}
          type="button"
          title="Open in the system browser"
          aria-label="Open in the system browser"
          disabled={!tab.url}
          onClick={() => void browserOpenExternal(tab.url).catch((caught) => setProblem(messageOf(caught)))}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
        >
          <ExternalLink id={`browser-external-icon-${tab.key}`} size={14} />
        </button>
      </form>
      {problem ? (
        <p id={`browser-error-${tab.key}`} className="shrink-0 border-b border-red-900/60 bg-red-950/40 px-3 py-1 text-xs text-red-200">
          {problem}
        </p>
      ) : null}
      <div id={`browser-surface-${tab.key}`} ref={surfaceRef} className="relative min-h-0 flex-1 bg-zinc-900">
        {tab.url ? null : (
          <p id={`browser-empty-${tab.key}`} className="absolute inset-0 flex items-center justify-center text-xs text-zinc-600">
            Enter an address to browse. Each browser tab keeps its own page.
          </p>
        )}
      </div>
    </div>
  );
}
