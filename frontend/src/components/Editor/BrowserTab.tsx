import { useViewMetrics } from "../../lib/performance/resource-tracker";
import { ArrowLeft, ArrowRight, Bug, Crosshair, ExternalLink, Minus, Paperclip, Plus, RotateCw, Send, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  BROWSER_ZOOM_STEP,
  DEFAULT_BROWSER_ZOOM,
  MAX_BROWSER_ZOOM,
  MIN_BROWSER_ZOOM,
  browserAddress,
  browserLabel,
  clampBrowserZoom,
  consumeBrowserLocation,
} from "../../lib/browser-address";
import { browserLayout, browserNavigate, browserOpen, browserOpenExternal, browserPick, browserPickCancel, browserReload, browserDevtools, browserZoom, releaseBrowser, retainBrowser, type BrowserBounds, type BrowserElement } from "../../lib/browser-client";
import { useTabDragging } from "../../lib/tab-drag";
import { useTerminalDragActive } from "../../lib/terminal-drag";
import { messageOf } from "../../lib/tree";
import { observeResize } from "../../lib/observe-resize";
import { useAgents } from "../../lib/stores/agents";
import { useEditor, type AgentEditorTab, type BrowserEditorTab } from "../../lib/stores/editor";

const HIDDEN: BrowserBounds = { x: 0, y: 0, width: 1, height: 1 };

type Props = {
  tab: BrowserEditorTab;
  active: boolean;
};

function useBrowserCovered(dragging: boolean, active: boolean) {
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    if (!active) return;
    const update = () => {
      const overlay = document.querySelector("[data-covers-browser]") !== null;
      const next = dragging || overlay || document.hidden;
      setCovered((current) => (current === next ? current : next));
    };
    update();
    const observer = new MutationObserver((records) => {
      const relevant = records.some((record) => {
        const node = record.target instanceof Element ? record.target : record.target.parentElement;
        return !node?.closest(".monaco-editor, .monaco-hover, .xterm");
      });
      if (relevant) update();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [dragging, active]);
  return covered;
}

function boundsOf(node: HTMLElement): BrowserBounds | null {
  const rect = node.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return null;
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

function openAgentTarget() {
  const editor = useEditor.getState();
  const visible = editor.groups
    .map((group) => (group.active ? editor.tabs[group.active] : undefined))
    .find((item): item is AgentEditorTab => item?.kind === "agent");
  if (visible) return { agent: visible.agent, session: visible.session };
  const any = Object.values(editor.tabs).find((item): item is AgentEditorTab => item.kind === "agent");
  if (any) return { agent: any.agent, session: any.session };
  const active = useAgents.getState().active;
  if (active.agent && active.name) return { agent: active.agent, session: active.name };
  return null;
}

export function BrowserTab({ tab, active }: Props) {
  useViewMetrics("browser", active);
  const tabDragging = useTabDragging(active);
  const terminalDragging = useTerminalDragActive(active);
  const dragging = tabDragging || terminalDragging;
  const covered = useBrowserCovered(dragging, active);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  const opening = useRef(false);
  const mounted = useRef(true);
  const [hasFrame, setHasFrame] = useState(false);
  const [draft, setDraft] = useState(tab.url);
  const [focused, setFocused] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<BrowserElement | null>(null);
  const pickGen = useRef(0);
  const [history, setHistory] = useState<{ pages: string[]; index: number }>(() => ({ pages: tab.url ? [tab.url] : [], index: 0 }));
  const fromHistory = useRef(false);
  const visible = active && !covered && Boolean(tab.url);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const label = browserLabel(tab.key);
  const zoom = clampBrowserZoom(tab.zoom ?? DEFAULT_BROWSER_ZOOM);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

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
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!tab.url || !visible || opened.current || opening.current) return;
    let cancelled = false;
    const load = async () => {
      const bounds = surfaceRef.current ? boundsOf(surfaceRef.current) : null;
      if (!bounds || cancelled) return;
      opening.current = true;
      try {
        await browserOpen(label, tab.url, bounds);
        if (!mounted.current) return;
        opened.current = true;
        consumeBrowserLocation(tab.key, tab.url);
        if (zoomRef.current !== DEFAULT_BROWSER_ZOOM) {
          void browserZoom(label, zoomRef.current / 100).catch((caught) => {
            if (mounted.current) setProblem(messageOf(caught));
          });
        }
        if (!visibleRef.current) {
          void browserLayout(label, HIDDEN, false);
          return;
        }
        const placed = surfaceRef.current ? boundsOf(surfaceRef.current) : null;
        if (placed) void browserLayout(label, placed, true);
        if (!cancelled) setProblem(null);
      } catch (caught) {
        if (!cancelled && mounted.current) setProblem(messageOf(caught));
      } finally {
        opening.current = false;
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
    if (!node || !visible) return;
    const place = () => {
      const bounds = boundsOf(node);
      if (bounds) setHasFrame(true);
      if (!opened.current) return;
      if (!bounds) {
        void browserLayout(label, HIDDEN, false);
        return;
      }
      void browserLayout(label, bounds, true);
    };
    place();
    const stopResize = observeResize(node, place);
    window.addEventListener("resize", place);
    return () => {
      stopResize();
      window.removeEventListener("resize", place);
      void browserLayout(label, HIDDEN, false);
    };
  }, [label, visible]);

  if (!active) return null;

  const reload = () => {
    if (!tab.url) return;
    setProblem(null);
    void browserReload(label).catch((caught) => {
      if (mounted.current) setProblem(messageOf(caught));
    });
  };

  const setPageZoom = (next: number) => {
    if (!tab.url) return;
    const clamped = clampBrowserZoom(next);
    if (clamped === zoom) return;
    zoomRef.current = clamped;
    setProblem(null);
    useEditor.getState().setBrowser(tab.id, { zoom: clamped });
    if (opened.current || opening.current) {
      void browserZoom(label, clamped / 100).catch((caught) => {
        if (mounted.current) setProblem(messageOf(caught));
      });
    }
  };

  const go = (value: string, record: boolean) => {
    const address = browserAddress(value);
    if (address === null) {
      setProblem("That address cannot be opened.");
      return;
    }
    setProblem(null);
    setDraft(address);
    if (address && address === tab.url) {
      reload();
      return;
    }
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

  const startPick = () => {
    if (!tab.url) return;
    const gen = ++pickGen.current;
    setPicking(true);
    setPicked(null);
    setProblem(null);
    void browserPick(label)
      .then((result) => {
        if (pickGen.current !== gen) return;
        setPicking(false);
        if (result?.selector) setPicked(result);
      })
      .catch((caught) => {
        if (pickGen.current !== gen) return;
        setPicking(false);
        setProblem(messageOf(caught));
      });
  };

  const stopPick = () => {
    pickGen.current += 1;
    setPicking(false);
    void browserPickCancel(label);
  };

  const attachToOpenAgent = (element: BrowserElement) => {
    const target = openAgentTarget();
    if (!target) {
      setProblem("Open an agent chat first.");
      return false;
    }
    useAgents.getState().select(target.agent, target.session);
    useEditor.getState().openAgent(target.agent, target.session);
    useAgents.getState().addPageContext(element);
    setProblem(null);
    return true;
  };

  const sendPicked = () => {
    if (!picked) return;
    if (attachToOpenAgent(picked)) setPicked(null);
  };

  const attachCurrentPage = () => {
    if (!tab.url) return;
    const labelName = tab.title.trim() || tab.url.replace(/^https?:\/\//, "");
    attachToOpenAgent({
      name: labelName,
      role: "page",
      selector: "body",
      text: "",
      html: "",
      url: tab.url,
      title: tab.title,
    });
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
          onClick={reload}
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
        <div
          id={`browser-zoom-${tab.key}`}
          role="group"
          aria-label="Browser zoom"
          className="flex shrink-0 items-center"
        >
          <button
            id={`browser-zoom-out-${tab.key}`}
            type="button"
            title="Zoom out"
            aria-label="Zoom out"
            disabled={!tab.url || zoom <= MIN_BROWSER_ZOOM}
            onClick={() => setPageZoom(zoom - BROWSER_ZOOM_STEP)}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
          >
            <Minus id={`browser-zoom-out-icon-${tab.key}`} size={14} />
          </button>
          <button
            id={`browser-zoom-reset-${tab.key}`}
            type="button"
            title="Reset zoom"
            aria-label={`Reset zoom (${zoom}%)`}
            disabled={!tab.url}
            onClick={() => setPageZoom(DEFAULT_BROWSER_ZOOM)}
            className="min-w-10 rounded px-1 py-0.5 text-[11px] tabular-nums text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
          >
            {zoom}%
          </button>
          <button
            id={`browser-zoom-in-${tab.key}`}
            type="button"
            title="Zoom in"
            aria-label="Zoom in"
            disabled={!tab.url || zoom >= MAX_BROWSER_ZOOM}
            onClick={() => setPageZoom(zoom + BROWSER_ZOOM_STEP)}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
          >
            <Plus id={`browser-zoom-in-icon-${tab.key}`} size={14} />
          </button>
        </div>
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
        <button
          id={`browser-devtools-${tab.key}`}
          type="button"
          title="Developer tools"
          aria-label="Developer tools"
          disabled={!tab.url}
          onClick={() => void browserDevtools(label).catch(caught => setProblem(messageOf(caught)))}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
        >
          <Bug id={`browser-devtools-icon-${tab.key}`} size={14} />
        </button>
        <button
          id={`browser-attach-${tab.key}`}
          type="button"
          title="Attach this page to the agent chat"
          aria-label="Attach this page to the agent chat"
          disabled={!tab.url}
          onClick={attachCurrentPage}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
        >
          <Paperclip id={`browser-attach-icon-${tab.key}`} size={14} />
        </button>
        <button
          id={`browser-select-${tab.key}`}
          type="button"
          title="Select an element to send to the agent"
          aria-label="Select an element"
          aria-pressed={picking}
          disabled={!tab.url}
          onClick={() => (picking ? stopPick() : startPick())}
          className={picking ? "rounded bg-sky-900 p-1 text-sky-200" : "rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"}
        >
          <Crosshair id={`browser-select-icon-${tab.key}`} size={14} />
        </button>
      </form>
      {picking || picked ? (
        <div id={`browser-pick-${tab.key}`} className="flex shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-300">
          <Crosshair id={`browser-pick-icon-${tab.key}`} size={12} className="shrink-0 text-sky-300" />
          <span id={`browser-pick-label-${tab.key}`} className="min-w-0 flex-1 truncate" title={picked ? `${picked.selector}\n${picked.url}` : undefined}>
            {picking ? "Click an element in the page. Escape cancels." : `${picked?.role ?? ""} ${picked?.name ?? ""}`.trim()}
          </span>
          {picked ? (
            <button
              id={`browser-send-${tab.key}`}
              type="button"
              onClick={sendPicked}
              className="flex shrink-0 items-center gap-1 rounded bg-sky-800 px-2 py-0.5 text-sky-100 hover:bg-sky-700"
            >
              <Send id={`browser-send-icon-${tab.key}`} size={12} />
              Send to agent
            </button>
          ) : null}
          <button
            id={`browser-pick-dismiss-${tab.key}`}
            type="button"
            aria-label={picking ? "Cancel selection" : "Dismiss selection"}
            onClick={() => {
              if (picking) stopPick();
              setPicked(null);
            }}
            className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X id={`browser-pick-dismiss-icon-${tab.key}`} size={12} />
          </button>
        </div>
      ) : null}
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
