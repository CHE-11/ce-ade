import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { browserCapabilities, browserClearData, browserInspector } from "@/lib/git-client";
import type { BrowserClearTarget } from "../../../../types/git";
import { Camera, Check, Cookie, Eraser, LoaderCircle } from "lucide-react";
import { beginOpening, dockingIssue, finishOpening, getDock, isOpening, split, subscribeDock, updateDock } from "@/lib/browser-devtools";
import { environment, frame } from "@/lib/browser-viewport";
import { BrowserDevtoolsDivider } from "./BrowserDevtoolsDivider";
import { BrowserDownloads } from "./BrowserDownloads";
import { BrowserViewportBar } from "./BrowserViewportBar";
import { BrowserViewportHandles } from "./BrowserViewportHandles";
import { useViewMetrics } from "../../lib/performance/resource-tracker";
import { cn } from "@/lib/cn";
import { ArrowLeft, ArrowRight, Bug, Crosshair, ExternalLink, Minus, Paperclip, Plus, RotateCw, Send, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  BROWSER_ZOOM_STEP,
  DEFAULT_BROWSER_ZOOM,
  DEFAULT_DEVTOOLS_ZOOM,
  MAX_BROWSER_ZOOM,
  MIN_BROWSER_ZOOM,
  browserAddress,
  browserAddressBarTarget,
  browserLabel,
  clampBrowserZoom,
  consumeBrowserLocation,
  markBrowserLocation,
} from "../../lib/browser-address";
import { hasBrowser, isDetached, subscribeHost, browserLayout, browserNavigate, browserOpen, browserOpenExternal, browserPick, browserPickCancel, browserReload, browserDevtools, browserZoom, releaseBrowser, retainBrowser, type BrowserBounds, type BrowserElement } from "../../lib/browser-client";
import { useTabDragging } from "../../lib/tab-drag";
import { useTerminalDragActive } from "../../lib/terminal-drag";
import { messageOf } from "../../lib/tree";
import { observeResize } from "../../lib/observe-resize";
import { useAgents } from "../../lib/stores/agents";
import { mediaFromFile, releasePreview } from "../../lib/agent-media";
import { pageContext, selectionFile } from "../../lib/selection-capture";
import type { PickedPage } from "../../lib/browser-client";
import { useEditor, type AgentEditorTab, type BrowserEditorTab } from "../../lib/stores/editor";

const HIDDEN: BrowserBounds = { x: 0, y: 0, width: 1, height: 1 };

type Props = {
  tab: BrowserEditorTab;
  defaultZoom?: number;
  defaultDevtoolsZoom?: number;
  active: boolean;
  updateTab?: (id: string, patch: Partial<Pick<BrowserEditorTab, "url" | "title" | "zoom">>) => void;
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
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["data-covers-browser"],
    });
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

function ZoomControls({ tabKey, zoom, onChange, onReset, inspector = false, disabled = false }: {
  onReset: () => void;
  tabKey: string;
  zoom: number;
  onChange: (zoom: number) => void;
  inspector?: boolean;
  disabled?: boolean;
}) {
  const id = inspector ? "browser-inspector-zoom" : "browser-zoom";
  const out = inspector ? "Zoom out of DevTools" : "Zoom out";
  const reset = inspector ? "Reset DevTools zoom" : "Reset zoom";
  const more = inspector ? "Zoom in on DevTools" : "Zoom in";
  const button = "rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-400 disabled:opacity-30";
  return (
    <div id={`${id}-${tabKey}`} role="group" aria-label={inspector ? "DevTools zoom" : "Browser zoom"}
      className="flex shrink-0 items-center">
      <button id={`${id}-out-${tabKey}`} type="button" aria-label={out}
        title={inspector ? out + " (Ctrl+-)" : out} disabled={disabled || zoom <= MIN_BROWSER_ZOOM}
        onClick={() => onChange(zoom - BROWSER_ZOOM_STEP)} className={cn(button, "p-1")}>
        <Minus id={`${id}-out-icon-${tabKey}`} size={14} />
      </button>
      <button id={`${id}-reset-${tabKey}`} type="button" aria-label={`${reset} (${zoom}%)`}
        title={inspector ? reset + " (Ctrl+0)" : reset} disabled={disabled}
        onClick={onReset}
        className={cn(button, "min-w-10 px-1 py-0.5 text-[11px] tabular-nums")}>
        {zoom}%
      </button>
      <button id={`${id}-in-${tabKey}`} type="button" aria-label={more}
        title={inspector ? more + " (Ctrl++)" : more} disabled={disabled || zoom >= MAX_BROWSER_ZOOM}
        onClick={() => onChange(zoom + BROWSER_ZOOM_STEP)} className={cn(button, "p-1")}>
        <Plus id={`${id}-in-icon-${tabKey}`} size={14} />
      </button>
    </div>
  );
}

export function BrowserTab({ tab, active, updateTab, defaultZoom = DEFAULT_BROWSER_ZOOM, defaultDevtoolsZoom = DEFAULT_DEVTOOLS_ZOOM }: Props) {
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
  const [clearing, setClearing] = useState<BrowserClearTarget | null>(null);
  const [cleared, setCleared] = useState<BrowserClearTarget | null>(null);
  useEffect(() => {
    if (!cleared) return;
    const timer = window.setTimeout(() => setCleared(null), 1600);
    return () => window.clearTimeout(timer);
  }, [cleared]);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<PickedPage | null>(null);
  const [attaching, setAttaching] = useState(false);
  const pickGen = useRef(0);
  useLayoutEffect(() => {
    setPicked(null);
    setPicking(false);
    setAttaching(false);
    return () => { pickGen.current++; };
  }, [tab.key, tab.url, active]);
  const label = browserLabel(tab.key);
  const detached = useSyncExternalStore(subscribeHost, () => isDetached(label));
  const dock = useSyncExternalStore(subscribeDock, () => getDock(label));
  const history = dock.history ?? { pages: tab.url ? [tab.url] : [], index: 0 };
  const setHistory = (change: (value: typeof history) => typeof history) =>
    updateDock(label, { history: change(history) });
  const fromHistory = useRef(false);
  const visible = !detached && active && !covered && Boolean(tab.url);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const urlRef = useRef(tab.url);
  urlRef.current = tab.url;
  useEffect(() => {
    if (!updateTab) return;
    let disposed = false;
    const location = listen<{ label: string; url: string }>("browser-location", ({ payload }) => {
      if (disposed || payload.label !== label) return;
      const url = browserAddress(payload.url);
      if (!url || url === urlRef.current) return;
      markBrowserLocation(tab.key, url);
      updateTab(tab.id, { url });
    }).catch(() => undefined);
    const title = listen<{ label: string; title: string }>("browser-title", ({ payload }) => {
      if (!disposed && payload.label === label) {
        updateTab(tab.id, { title: payload.title.replace(/[\u0000-\u001f]/g, "").slice(0, 180).trim() });
      }
    }).catch(() => undefined);
    return () => {
      disposed = true;
      for (const subscription of [location, title]) void subscription.then(stop => stop?.());
    };
  }, [label, tab.id, tab.key, updateTab]);

  function update(patch: Partial<Pick<BrowserEditorTab, "url" | "title" | "zoom">>) {
    if (!updateTab) return useEditor.getState().setBrowser(tab.id, patch);
    updateTab(tab.id, patch);
    return true;
  }
  const docked = dock.status !== "closed";
  const rowRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0, row: 0 });
  const preview = dock.preview;
  const box = preview && frame(preview, area.width, area.height);
  const [loaded, setLoaded] = useState(false);
  const zoom = clampBrowserZoom(tab.zoom ?? defaultZoom);
  const inspectorZoom = clampBrowserZoom(dock.inspectorZoom ?? defaultDevtoolsZoom);
  useEffect(() => {
    if (!loaded || !visible || preview) return;
    let cancelled = false;
    void browserZoom(label, zoom / 100).catch(error => {
      if (!cancelled) setProblem(messageOf(error));
    });
    return () => { cancelled = true; };
  }, [label, loaded, visible, preview, zoom]);

  useEffect(() => {
    // Keep an unsent search in a blank editor tab when switching tabs.
    if (!focused && (tab.url || updateTab)) setDraft(tab.url);
  }, [focused, tab.url, updateTab]);

  useEffect(() => {
    if (!tab.url || detached) return;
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
    if (!tab.url || !visible || opening.current) return;
    if (opened.current && hasBrowser(label)) return;
    opened.current = false;
    let cancelled = false;
    const load = async () => {
      const bounds = surfaceRef.current ? boundsOf(surfaceRef.current) : null;
      if (!bounds || cancelled) return;
      opening.current = true;
      try {
        await browserOpen(label, tab.url, bounds);
        if (!mounted.current) return;
        opened.current = true;
        setLoaded(true);
        consumeBrowserLocation(tab.key, tab.url);
        if (!visibleRef.current) {
          void browserLayout(label, HIDDEN, false);
          return;
        }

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
    // Consume agent-driven URL changes even before this tab has been selected.
    if (!tab.url || consumeBrowserLocation(tab.key, tab.url) || !opened.current) return;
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

  const native = () => browserDevtools(label).catch(e => setProblem(messageOf(e)));
  const closeDock = async () => {
    updateDock(label, { status: "closed", preview: null, error: undefined });
    await browserInspector(label, false).catch(e => setProblem(messageOf(e)));
  };
  const openDock = async () => {
    setProblem(null);
    const request = beginOpening(label);
    try {
      const capabilities = await browserCapabilities(label);
      if (!isOpening(label, request)) return;
      if (!capabilities.supported) {
        updateDock(label, { status: "closed", request: undefined });
        return native();
      }
      const issue = dockingIssue(capabilities);
      if (issue) {
        finishOpening(label, request, issue);
        return;
      }
      await browserInspector(label, true);
      finishOpening(label, request);
    } catch (error) {
      finishOpening(label, request, messageOf(error));
    }
  };
  useEffect(() => {
    if (!visible || !loaded) return;
    const toggle = () => void (docked ? closeDock() : openDock());
    const shortcut = (event: KeyboardEvent) => {
      if (event.key !== "F12" && !(event.ctrlKey && event.shiftKey && event.code === "KeyI")) return;
      if (!updateTab && useEditor.getState().groups.find(g => g.id === useEditor.getState().activeGroup)?.active !== tab.id) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) toggle();
    };
    window.addEventListener("keydown", shortcut, true);
    const stop = listen<string>("browser-toggle-tools", event => {
      if (event.payload === label) toggle();
    }).catch(() => undefined);
    return () => {
      window.removeEventListener("keydown", shortcut, true);
      void stop.then(dispose => dispose?.());
    };
  }, [visible, loaded, docked, label, tab.id, updateTab]);

  useEffect(() => {
    if (!visible || dock.status !== "ready") return;
    const stop = listen<[string, number]>("browser-inspector-zoom", ({ payload: [target, step] }) => {
      if (target !== label) return;
      const current = getDock(label);
      if (current.status !== "ready") return;
      const zoom = current.inspectorZoom ?? defaultDevtoolsZoom;
      updateDock(label, { inspectorZoom: step === 0 ? undefined : clampBrowserZoom(zoom + step * BROWSER_ZOOM_STEP) });
    }).catch(() => undefined);
    return () => { void stop.then(dispose => dispose?.()); };
  }, [visible, dock.status, label, defaultDevtoolsZoom]);

  useEffect(() => {
    const failed = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail.label !== label) return;
      setProblem(messageOf(detail.error));
      if (getDock(label).preview) updateDock(label, { preview: null });
    };
    window.addEventListener("browser-layout-error", failed);
    return () => window.removeEventListener("browser-layout-error", failed);
  }, [label]);

  useLayoutEffect(() => {
    if (!visible) return;
    return () => { void browserLayout(label, HIDDEN, false); };
  }, [visible, label]);

  useLayoutEffect(() => {
    const node = surfaceRef.current, row = rowRef.current;
    if (!node || !row || !visible) return;
    let raf = 0;
    const place = () => {
      raf = 0;
      const bounds = boundsOf(node);
      if (!bounds) {
        void browserLayout(label, HIDDEN, false);
        return;
      }
      setHasFrame(true);
      const width = node.clientWidth, height = node.clientHeight;
      if (width !== area.width || height !== area.height || row.clientWidth !== area.row) {
        setArea({ width, height, row: row.clientWidth });
      }
      if (!loaded) return;
      const panel = inspectorRef.current && dock.status === "ready" ? boundsOf(inspectorRef.current) : null;
      const inspector = panel && { ...panel, zoom: inspectorZoom / 100 };
      if (!preview || !inspector) {
        void browserLayout(label, bounds, true, inspector, null, zoom/100);
        return;
      }
      const f = frame(preview, width, height);
      const x = Math.max(0, node.scrollLeft - f.left), y = Math.max(0, node.scrollTop - f.top);
      const left = Math.max(0, f.left - node.scrollLeft), top = Math.max(0, f.top - node.scrollTop);
      void browserLayout(label, {
        x: bounds.x + left, y: bounds.y + top,
        width: Math.min(width-left, f.width-x), height: Math.min(height-top, f.height-y),
      }, true, inspector, { width: preview.width, height: preview.height, scale: f.scale,
        environment: environment(preview), x: x/f.scale, y: y/f.scale }, zoom/100);
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(place); };
    schedule();
    const stops = [observeResize(node, schedule), observeResize(row, schedule)];
    node.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(raf);
      stops.forEach(stop => stop());
      node.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [label, visible, loaded, dock, area, preview, zoom, inspectorZoom]);

  if (!active) return null;

  const clearData = async (target: BrowserClearTarget) => {
    if (clearing || !loaded || !tab.url) return;
    setClearing(target);
    setCleared(null);
    setProblem(null);
    try {
      await browserClearData(label, target, tab.url);
      setCleared(target);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setClearing(null);
    }
  };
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
    if (preview || clamped === zoom) return;
    setProblem(null);
    update({ zoom: clamped });
  };

  const go = (value: string, record: boolean) => {
    const address = browserAddressBarTarget(value);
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
    if (!update({ url: address })) {
      setProblem("That address cannot be opened.");
    }
  };

  const goHistory = (next: number) => {
    const page = history.pages[next];
    if (!page) return;
    fromHistory.current = true;
    setHistory((current) => ({ ...current, index: next }));
    update({ url: page });
  };

  const startPick = () => {
    if (!tab.url) return;
    const gen = ++pickGen.current;
    setPicking(true);
    setPicked(null);
    setProblem(null);
    void browserPick(label, navigator.platform.startsWith("Win"))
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

  const sendPicked = async (full: boolean) => {
    if (!picked || attaching) return;
    const target = openAgentTarget();
    if (!target) return setProblem("Open an agent chat first.");
    const gen = pickGen.current;
    const project = useAgents.getState().project;
    setAttaching(true);
    try {
      const { context, capture } = pageContext(picked);
      if (capture) {
        const result = await mediaFromFile(project, await selectionFile(capture, full));
        if ("error" in result) throw new Error(result.error);
        const current = openAgentTarget();
        if (gen !== pickGen.current || project !== useAgents.getState().project ||
            target.agent !== current?.agent || target.session !== current?.session) {
          releasePreview(result.media.previewUrl);
          return;
        }
        useAgents.getState().addMedia(result.media, target);
      }
      if (attachToOpenAgent(context)) setPicked(null);
    } catch (error) {
      if (gen === pickGen.current) setProblem(messageOf(error));
    } finally {
      if (gen === pickGen.current) setAttaching(false);
    }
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
    detached ? <div id={"browser-away-"+tab.key} className="flex flex-1 items-center justify-center">
      <button id={"browser-return-"+tab.key} className="rounded bg-zinc-800 px-3 py-2 text-sm hover:bg-zinc-700" onClick={() => window.dispatchEvent(new CustomEvent("browser-return", { detail: label }))}>Dock browser back here</button>
    </div> : <div id={`browser-tab-${tab.key}`} className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-900">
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
        <div id={`browser-address-tools-${tab.key}`} className="@container flex min-w-0 flex-1 items-center gap-1">
          {/* Reserve the normal width while the focused input grows over adjacent controls. */}
          <div id={`browser-address-slot-${tab.key}`} className="min-w-0 flex-1">
            <input
              id={`browser-url-${tab.key}`}
              value={draft}
              placeholder="Search DuckDuckGo or enter a URL"
              aria-label="Search DuckDuckGo or enter a URL"
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              className="relative block w-full min-w-full max-w-[100cqw] rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:z-10 focus:border-sky-700 supports-[field-sizing:content]:focus:not-placeholder-shown:w-auto field-sizing-content"
            />
          </div>
          {/Windows/i.test(navigator.userAgent) && ([
            ["cache", Eraser, "Clear HTTP cache for all tabs in this browser profile and reload"],
            ["site", Cookie, "Delete cookies and site data for this site and reload (may sign you out)"],
            ["mediaPermissions", Camera, "Reset this site's camera and microphone permissions and reload"],
          ] as const).map(([target, Icon, title]) => {
            const id = `browser-clear-${target}-${tab.key}`;
            return <button id={id} key={target} type="button" title={title} aria-label={title}
              disabled={!loaded || !tab.url || !!clearing} onClick={() => void clearData(target)}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40">
              {clearing === target ? <LoaderCircle id={id+"-busy"} className="animate-spin" size={14} />
                : cleared === target ? <Check id={id+"-done"} className="text-emerald-400" size={14} />
                : <Icon id={id+"-icon"} size={14} />}
            </button>;
          })}
          <ZoomControls tabKey={tab.key} zoom={zoom} disabled={!!preview || !tab.url} onChange={setPageZoom}
            onReset={() => update({ zoom: undefined })} />
          <BrowserDownloads key={label} label={label} active={active} />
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
            disabled={!loaded || !tab.url}
            aria-pressed={docked}
            onClick={() => void (docked ? closeDock() : openDock())}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30 aria-pressed:bg-sky-900 aria-pressed:text-sky-200"
          >
            <Bug id={`browser-devtools-icon-${tab.key}`} size={14} />
          </button>
          {!updateTab && <>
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
          </>}
        </div>
      </form>
      {picking || picked ? (
        <div id={`browser-pick-${tab.key}`} className="flex shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-300">
          <Crosshair id={`browser-pick-icon-${tab.key}`} size={12} className="shrink-0 text-sky-300" />
          <span id={`browser-pick-label-${tab.key}`} className="min-w-0 flex-1 truncate" title={picked ? `${picked.selector}\n${picked.url}` : undefined}>
            {picking ? (navigator.platform.startsWith("Win") ? "Click an element or drag to crop. Esc cancels." : "Click an element. Esc cancels.") : `${picked?.role ?? ""} ${picked?.name ?? ""}`.trim()}
          </span>
          {picked?.image && (
            <button id={`browser-send-full-${tab.key}`} type="button" disabled={attaching}
              onClick={() => void sendPicked(true)} className="text-zinc-400 hover:text-white">
              Attach full viewport
            </button>
          )}
          {picked ? (
            <button
              id={`browser-send-${tab.key}`}
              type="button"
              disabled={attaching}
              onClick={() => void sendPicked(false)}
              className="flex shrink-0 items-center gap-1 rounded bg-sky-800 px-2 py-0.5 text-sky-100 hover:bg-sky-700"
            >
              <Send id={`browser-send-icon-${tab.key}`} size={12} />
              {picked.image ? "Attach crop to agent" : "Send to agent"}
            </button>
          ) : null}
          <button
            id={`browser-pick-dismiss-${tab.key}`}
            type="button"
            aria-label={picking ? "Cancel selection" : "Dismiss selection"}
            disabled={attaching}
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
      <div id={"browser-row-"+label} ref={rowRef} className="flex min-h-0 flex-1 overflow-hidden">
        <div id={"browser-column-"+label} className="flex min-w-0 flex-col" style={{ width: docked && area.row ? split(area.row,dock.ratio) : "100%" }}>
          {dock.status === "ready" && <BrowserViewportBar id={"browser-viewport-"+label} area={area} preview={preview} scale={box?.scale ?? 1}
            change={value => updateDock(label, { preview: value })} />}
          <div id={"browser-surface-"+tab.key} ref={surfaceRef} className="relative min-h-0 flex-1 overflow-auto bg-zinc-900">
            {box && preview && <div id={"browser-canvas-"+label} style={{ width: box.width+24, height: box.height+24 }}>
              <div id={"browser-frame-"+label} className="absolute shadow-lg ring-1 ring-zinc-700"
                style={{ width: box.width, height: box.height, left: box.left, top: box.top }}>
                <BrowserViewportHandles id={"browser-handle-"+label} preview={preview} scale={box.scale} area={area}
                  change={value => updateDock(label, { preview: value })} />
              </div>
            </div>}
            {!tab.url && <p id={"browser-empty-"+tab.key} className="absolute inset-0 flex items-center justify-center text-xs text-zinc-600">
              Enter a URL or search DuckDuckGo.
            </p>}
          </div>
        </div>
        {docked && <>
          <BrowserDevtoolsDivider id={"browser-divider-"+label} width={area.row} ratio={dock.ratio}
            change={ratio => updateDock(label, { ratio })} />
          <div id={"browser-inspector-"+label} className="flex min-w-0 flex-1 flex-col overflow-auto bg-zinc-950 text-xs text-zinc-300">
            {dock.status === "ready" ? <>
              <div id={"browser-inspector-toolbar-"+label} className="flex h-9 shrink-0 items-center justify-between gap-1 overflow-x-auto border-b border-zinc-800 px-2">
                <span id={"browser-inspector-title-"+label} className="truncate font-medium">DevTools</span>
                <ZoomControls tabKey={tab.key} inspector zoom={inspectorZoom}
                  onReset={() => updateDock(label, { inspectorZoom: undefined })}
                  onChange={next => updateDock(label, { inspectorZoom: clampBrowserZoom(next) })} />
              </div>
              <div id={"browser-inspector-surface-"+label} ref={inspectorRef} className="min-h-0 flex-1" />
            </> : <div id={"browser-inspector-status-"+label} role="status" className="flex flex-wrap gap-3 p-3">
              <p id={"browser-inspector-message-"+label} className="w-full">{dock.error ?? "Opening developer tools…"}</p>
              {dock.error && <>
                <button id={"browser-retry-"+label} className="text-sky-300" onClick={() => void openDock()}>Retry</button>
                <button id={"browser-native-"+label} className="text-sky-300" onClick={() => void closeDock().then(native)}>Open native DevTools</button>
              </>}
              <button id={"browser-close-tools-"+label} onClick={() => void closeDock()}>Close</button>
            </div>}
          </div>
        </>}
      </div>
    </div>
  );
}
