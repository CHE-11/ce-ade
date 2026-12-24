import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useState } from "react";
import { browserLabel } from "@/lib/browser-address";
import { retainPage } from "@/lib/browser-agent";
import { adoptBrowser, browserOpen, discardLostBrowser, isDetached, releaseBrowser, retainBrowser, setDetached } from "@/lib/browser-client";
import { getDock, subscribeDock, updateDock, type Dock } from "@/lib/browser-devtools";
import { browserWindow } from "@/lib/git-client";
import { savedBrowsers, saveBackgroundBrowser, useEditor, type BrowserEditorTab } from "@/lib/stores/editor";
import { BrowserTab } from "./BrowserTab";
import { useSettings } from "@/lib/stores/settings";

type ZoomDefaults = { defaultZoom?: number; defaultDevtoolsZoom?: number };
type Snapshot = { live: boolean; tab: BrowserEditorTab; dock: Dock } & ZoomDefaults;
type Patch = Partial<Pick<BrowserEditorTab, "url" | "title" | "zoom">>;

export function installBrowserWindows() {
  window.addEventListener("browser-detach", event => {
    void detach((event as CustomEvent<string>).detail).catch(error => window.alert(String(error)));
  });
}

async function detach(id: string) {
  const state = useEditor.getState();
  const tab = state.tabs[id];
  const project = state.project;
  if (tab?.kind !== "browser") return;
  const label = browserLabel(tab.key);
  if (isDetached(label)) return;
  if (getDock(label).status === "opening") throw Error("Wait for DevTools to open before moving this tab.");
  if (project) retainPage(project, tab.key);
  retainBrowser(label);
  setDetached(label, true);
  const channel = new BroadcastChannel("float-" + label);
  let live = false;
  let ready = false;
  let moved = false;
  let returning = false;
  let timer = 0;
  let unsubscribe = () => {};
  let stopZoom = () => {};
  let unlisten = () => {};
  const current = () => {
    const editor = useEditor.getState();
    const tabs = editor.project === project ? Object.values(editor.tabs) : project ? savedBrowsers(project).tabs : [];
    return tabs.find((t): t is BrowserEditorTab => t.kind === "browser" && t.key === tab.key);
  };
  const zoomDefaults = (): ZoomDefaults => {
    const { settings } = useSettings.getState();
    return { defaultZoom: settings?.browserZoom, defaultDevtoolsZoom: settings?.devtoolsZoom };
  };
  const start = () => {
    if (!ready || !moved) return;
    channel.postMessage({ live, tab: current() ?? tab, dock: getDock(label), ...zoomDefaults() });
    stopZoom = useSettings.subscribe(({ settings }, previous) => {
      if (settings?.browserZoom !== previous.settings?.browserZoom || settings?.devtoolsZoom !== previous.settings?.devtoolsZoom) {
        channel.postMessage(zoomDefaults());
      }
    });
  };
  const cleanup = () => {
    unsubscribe();
    stopZoom();
    unlisten();
    window.clearTimeout(timer);
    window.removeEventListener("browser-return", onReturn);
    channel.close();
    setDetached(label, false);
    releaseBrowser(label);
  };
  async function dock() {
    if (!moved || returning) return;
    returning = true;
    try {
      const returned = await browserWindow({ label, detach: false, empty: false });
      if (returned) adoptBrowser(label);
      cleanup();
      const editor = useEditor.getState();
      const restored = current();
      if (restored && editor.project === project) {
        editor.activate(restored.id, editor.groups.find(g => g.tabs.includes(restored.id))?.id);
      }
    } catch (error) {
      returning = false;
      window.alert(String(error));
    }
  }
  function onReturn(event: Event) {
    if ((event as CustomEvent).detail === label) void dock();
  }
  window.addEventListener("browser-return", onReturn);
  channel.onmessage = ({ data }) => {
    if (data === "visible") window.clearTimeout(timer);
    else if (data === "ready") { ready = true; start(); }
    else if (data === "dock") void dock();
    else if (data.dock) updateDock(label, data.dock);
    else if (typeof data === "object" && data && "zoom" in data) {
      const item = current();
      if (!item) return;
      if (useEditor.getState().project === project) useEditor.getState().setBrowser(item.id, { zoom: data.zoom });
      else if (project) saveBackgroundBrowser(project, { ...item, zoom: data.zoom });
    }
  };
  try {
    unlisten = await listen<string>("browser-host-lost", ({ payload }) => {
      if (payload !== label) return;
      discardLostBrowser(label);
      cleanup();
      window.alert("The browser window closed unexpectedly. The page will reopen from its last address.");
    });
    if (tab.url) await browserOpen(label, tab.url, { x: -4096, y: -4096, width: 800, height: 600 });
    live = await browserWindow({ label, detach: true, empty: !tab.url });
    moved = true;
    timer = window.setTimeout(() => void dock(), 15000);
    start();
    unsubscribe = useEditor.subscribe((next, previous) => {
      if ((next.tabs !== previous.tabs || next.project !== previous.project ||
           next.savedRevision !== previous.savedRevision) && !current()) void dock();
    });
    if (!current()) void dock();
  } catch (error) {
    cleanup();
    throw error;
  }
}

export function BrowserWindow() {
  const [tab, setTab] = useState<BrowserEditorTab>();
  const [defaults, setDefaults] = useState<ZoomDefaults>({});
  const [channel] = useState(() => new BroadcastChannel(getCurrentWindow().label));
  const update = useCallback((_id: string, patch: Patch) => {
    setTab(current => current && { ...current, ...patch });
    if ("zoom" in patch) channel.postMessage({ zoom: patch.zoom });
  }, [channel]);
  useEffect(() => {
    const host = getCurrentWindow();
    let stop = () => {};
    channel.onmessage = ({ data }: MessageEvent<Snapshot | ZoomDefaults>) => {
      setDefaults({ defaultZoom: data.defaultZoom, defaultDevtoolsZoom: data.defaultDevtoolsZoom });
      if (!("tab" in data)) return;
      const label = browserLabel(data.tab.key);
      if (data.live) adoptBrowser(label);
      getDock(label);
      updateDock(label, data.dock);
      stop = subscribeDock(() => {
        const dock = getDock(label);
        if (dock.status !== "opening") channel.postMessage({ dock });
      });
      setTab(data.tab);
      void host.show().then(() => channel.postMessage("visible"), () => channel.postMessage("dock"));
    };
    const close = host.onCloseRequested(event => {
      event.preventDefault();
      channel.postMessage("dock");
    });
    void close.then(() => channel.postMessage("ready"));
    return () => { stop(); channel.close(); void close.then(dispose => dispose()); };
  }, [channel]);
  useEffect(() => {
    if (tab) void getCurrentWindow().setTitle(tab.title || tab.url);
  }, [tab]);
  if (!tab) return null;
  return <main id="browser-window" className="flex h-screen flex-col bg-zinc-900 text-zinc-100">
    <button id="browser-dock" className="self-end px-3 py-1 text-xs hover:bg-zinc-700" onClick={() => channel.postMessage("dock")}>Dock back to editor</button>
    <BrowserTab tab={tab} active {...defaults} updateTab={update} />
  </main>;
}
