import { listen } from "@tauri-apps/api/event";
import { browserAddress, browserLabel, BROWSER_TAB_LIMIT, markBrowserLocation, newBrowserKey } from "./browser-address";
import { sameProject } from "./paths";
import { browserOpen, browserNavigate, releaseBrowser, retainBrowser, browserReload, browserReply, browserSyncTabs, type BrowserTabSnapshot } from "./browser-client";
import { savedBrowsers, saveBackgroundBrowser, activeTabOf, tabTitle, useEditor, type BrowserEditorTab } from "./stores/editor";

type BrowserRequest = {
  project: string;
  id: string;
  action: string;
  url?: string | null;
  key?: string | null;
};

function browserTabs() {
  return Object.values(useEditor.getState().tabs).filter((tab): tab is BrowserEditorTab => tab.kind === "browser");
}

function tabByKey(key: string) {
  return browserTabs().find((tab) => tab.key === key) ?? null;
}

function focusedBrowser() {
  const state = useEditor.getState();
  const active = activeTabOf(state);
  if (active?.kind === "browser") return active;
  const group = state.groups.find((item) => item.id === state.activeGroup);
  const inGroup = group?.tabs.map((id) => state.tabs[id]).find((tab): tab is BrowserEditorTab => tab?.kind === "browser");
  return inGroup ?? browserTabs()[0] ?? null;
}

/** Keeps an active agent chat visible when another editor pane is available for the browser. */
function preferredBrowserGroup(): string | undefined {
  const state = useEditor.getState();
  if (state.groups.length <= 1) return undefined;
  const active = activeTabOf(state);
  if (active?.kind !== "agent") return undefined;
  const withBrowser = state.groups.find(
    (group) =>
      group.id !== state.activeGroup &&
      group.tabs.some((id) => state.tabs[id]?.kind === "browser"),
  );
  if (withBrowser) return withBrowser.id;
  const other = state.groups.find((group) => group.id !== state.activeGroup);
  return other?.id;
}

/** Focuses an open browser tab showing `url`, or opens one (preferring a non-agent pane when split). */
export function focusOrOpenBrowser(url: string): string {
  const address = browserAddress(url);
  if (address === null) return "";
  const state = useEditor.getState();
  const normalized = address.replace(/\/+$/, "");
  const existing = browserTabs().find(
    (tab) => tab.url === address || tab.url.replace(/\/+$/, "") === normalized,
  );
  if (existing) {
    const group = state.groups.find((item) => item.tabs.includes(existing.id));
    state.activate(existing.id, group?.id);
    return existing.id;
  }
  const group = preferredBrowserGroup();
  return state.openBrowser(address, group ? { group } : undefined);
}

function describe(tab: BrowserEditorTab, activeId: string | null): BrowserTabSnapshot {
  return { key: tab.key, url: tab.url, title: tabTitle(tab), active: tab.id === activeId };
}

function currentTabSnapshots(): BrowserTabSnapshot[] {
  const editor = useEditor.getState();
  const active = activeTabOf(editor);
  return Object.values(editor.tabs)
    .filter((tab): tab is BrowserEditorTab => tab.kind === "browser")
    .map((tab) => describe(tab, active?.id ?? null));
}

function isVisibleProject(project: string) {
  const current = useEditor.getState().project;
  return Boolean(current && sameProject(current, project));
}

// Keep agent pages alive across editor unmounts. The normal BrowserTab layout
// takes over placement when the user returns to the owning project.
const owners = new Map<string, string>();
function retainPage(project: string, key: string) {
  if (owners.has(key)) return;
  owners.set(key, project);
  retainBrowser(browserLabel(key));
}

function releasePage(key: string) {
  if (owners.delete(key)) releaseBrowser(browserLabel(key));
}

async function runBackgroundRequest({ project, action, key, url }: BrowserRequest) {
  const { tabs, active } = savedBrowsers(project);
  if (action === "list") return { tabs: tabs.map(tab => describe(tab, active)) };
  const current = key ? tabs.find(tab => tab.key === key) : tabs.find(tab => tab.id === active) ?? tabs[0];
  if (key && !current) throw new Error("That browser tab is not open in this project.");
  if (action === "close" && current && key) {
    useEditor.getState().dropSavedTabs(project, [current.id]);
    return { key };
  }
  const opening = action === "open" || (action === "navigate" && !current);
  let tab = current;
  if (opening || action === "navigate") {
    const address = browserAddress(url ?? "");
    if (!address) throw new Error("That address cannot be opened.");
    if (opening && tabs.length >= BROWSER_TAB_LIMIT) throw new Error("Close a browser tab first.");
    tab = saveBackgroundBrowser(project, opening || !current
      ? { kind: "browser", key: newBrowserKey(), id: "", url: address, title: "" }
      : { ...current, url: address }, true);
  } else if (action !== "show" && action !== "reload") {
    throw new Error("Unknown browser request.");
  }
  if (!tab?.url) throw new Error("That browser tab is not open.");
  const label = browserLabel(tab.key);
  retainPage(project, tab.key);
  await browserOpen(label, tab.url, { x: -4096, y: -4096, width: 1280, height: 800 });
  if (action === "reload" || (action === "navigate" && current?.url === tab.url)) {
    await browserReload(label);
  } else if (action === "navigate" && current) {
    await browserNavigate(label, tab.url);
  }
  return describe(tab, opening || action === "navigate" ? tab.id : active);
}

async function runRequest(request: BrowserRequest) {
  if (!request.project) throw new Error("Browser project missing. Start a new agent session.");
  if (!isVisibleProject(request.project)) return runBackgroundRequest(request);
  const editor = useEditor.getState();
  const url = request.url?.trim() ?? "";
  const key = request.key?.trim() ?? "";
  if (request.action === "list") {
    return { tabs: currentTabSnapshots() };
  }
  if (key && !tabByKey(key)) throw new Error("That browser tab is not open in this project.");
  if (request.action === "open") {
    if (browserTabs().length >= BROWSER_TAB_LIMIT) {
      throw new Error(`Close a browser tab first. ${BROWSER_TAB_LIMIT} are already open.`);
    }
    const group = preferredBrowserGroup();
    const id = editor.openBrowser(url, group ? { group } : undefined);
    const tab = id ? useEditor.getState().tabs[id] : undefined;
    if (!id || tab?.kind !== "browser") throw new Error("That address cannot be opened.");
    retainPage(request.project, tab.key);
    return describe(tab, tab.id);
  }
  if (request.action === "navigate") {
    const current = key ? tabByKey(key) : focusedBrowser();
    if (!current) {
      if (browserTabs().length >= BROWSER_TAB_LIMIT) {
        throw new Error(`Close a browser tab first. ${BROWSER_TAB_LIMIT} are already open.`);
      }
      const group = preferredBrowserGroup();
      const id = editor.openBrowser(url, group ? { group } : undefined);
      const tab = id ? useEditor.getState().tabs[id] : undefined;
      if (!id || tab?.kind !== "browser") throw new Error("That address cannot be opened.");
      retainPage(request.project, tab.key);
      return describe(tab, tab.id);
    }
    retainPage(request.project, current.key);
    const sameUrl = current.url === url;
    if (!sameUrl && !editor.setBrowser(current.id, { url })) throw new Error("That address cannot be opened.");
    const group = useEditor.getState().groups.find((item) => item.tabs.includes(current.id));
    useEditor.getState().activate(current.id, group?.id);
    if (sameUrl) await browserReload(browserLabel(current.key));
    const next = useEditor.getState().tabs[current.id];
    if (next?.kind !== "browser") throw new Error("That browser tab is not open.");
    return describe(next, next.id);
  }
  if (request.action === "reload") {
    const current = key ? tabByKey(key) : focusedBrowser();
    if (!current) throw new Error("That browser tab is not open.");
    retainPage(request.project, current.key);
    const group = useEditor.getState().groups.find((item) => item.tabs.includes(current.id));
    useEditor.getState().activate(current.id, group?.id);
    await browserReload(browserLabel(current.key));
    const next = useEditor.getState().tabs[current.id];
    if (next?.kind !== "browser") throw new Error("That browser tab is not open.");
    return describe(next, next.id);
  }
  if (request.action === "show") {
    const current = key ? tabByKey(key) : focusedBrowser();
    if (!current) throw new Error("That browser tab is not open.");
    retainPage(request.project, current.key);
    const group = useEditor.getState().groups.find((item) => item.tabs.includes(current.id));
    if (group && group.active !== current.id) {
      useEditor.getState().activate(current.id, group.id);
    } else if (!group) {
      useEditor.getState().activate(current.id, undefined);
    }
    const next = useEditor.getState().tabs[current.id];
    if (next?.kind !== "browser") throw new Error("That browser tab is not open.");
    return describe(next, next.id);
  }
  if (request.action === "close") {
    const tab = tabByKey(key);
    if (!tab) throw new Error("That browser tab is not open.");
    useEditor.getState().closeTabs([tab.id]);
    return { key: tab.key };
  }
  throw new Error("Unknown browser request.");
}

/** Opens, moves, and lists editor browser tabs when the agent asks. */
export function startBrowserAgent() {
  let lastSnapshot = "";
  const pushTabs = () => {
    const { project } = useEditor.getState();
    const tabs = currentTabSnapshots().map(tab => ({ ...tab, project: project ?? "" }));
    for (const [key, owner] of owners) {
      const exists = isVisibleProject(owner)
        ? tabs.some(tab => tab.key === key)
        : savedBrowsers(owner).tabs.some(tab => tab.key === key);
      if (!exists) releasePage(key);
    }
    const signature = JSON.stringify(tabs);
    if (signature === lastSnapshot) return;
    lastSnapshot = signature;
    void browserSyncTabs(tabs);
  };
  pushTabs();
  const stopSync = useEditor.subscribe((state, prev) => {
    if (state.tabs !== prev.tabs || state.groups !== prev.groups || state.activeGroup !== prev.activeGroup ||
        state.project !== prev.project || state.savedRevision !== prev.savedRevision) pushTabs();
  });

  const requests = listen<BrowserRequest>("browser-request", (event) => {
    const request = event.payload;
    void runRequest(request)
      .then((result) => browserReply(request.id, result, null))
      .catch((caught) => {
        const message = caught instanceof Error ? caught.message : "The browser request failed.";
        return browserReply(request.id, null, message);
      });
  });
  const popups = listen<{ label: string; url: string }>("browser-popup", (event) => {
    const url = event.payload.url;
    if (browserAddress(url) === null) return;
    const key = event.payload.label?.slice("browser-".length);
    const project = owners.get(key);
    if (project && !isVisibleProject(project)) {
      void runBackgroundRequest({ id: "", action: "open", project, url }).catch(console.error);
      return;
    }
    if (!tabByKey(key)) return;
    if (browserTabs().length >= BROWSER_TAB_LIMIT) return;
    const group = preferredBrowserGroup();
    useEditor.getState().openBrowser(url, group ? { group } : undefined);
  });
  const locations = listen<{ label: string; url: string }>("browser-location", (event) => {
    const key = event.payload.label.startsWith("browser-") ? event.payload.label.slice("browser-".length) : "";
    const address = browserAddress(event.payload.url);
    const project = owners.get(key);
    if (project && !isVisibleProject(project)) {
      const saved = savedBrowsers(project).tabs.find(tab => tab.key === key);
      if (saved && address && address !== saved.url) saveBackgroundBrowser(project, { ...saved, url: address });
      return;
    }
    const tab = tabByKey(key);
    if (!tab) return;
    if (!address || address === tab.url) return;
    markBrowserLocation(key, address);
    useEditor.getState().setBrowser(tab.id, { url: address });
  });
  const titles = listen<{ label: string; title: string }>("browser-title", (event) => {
    const key = event.payload.label.startsWith("browser-") ? event.payload.label.slice("browser-".length) : "";
    const project = owners.get(key);
    if (project && !isVisibleProject(project)) {
      const saved = savedBrowsers(project).tabs.find(tab => tab.key === key);
      if (saved && saved.title !== event.payload.title) saveBackgroundBrowser(project, { ...saved, title: event.payload.title });
      return;
    }
    const tab = tabByKey(key);
    if (!tab) return;
    useEditor.getState().setBrowser(tab.id, { title: event.payload.title });
  });
  return () => {
    stopSync();
    for (const key of owners.keys()) releasePage(key);
    void requests.then((stop) => stop());
    void popups.then((stop) => stop());
    void locations.then((stop) => stop());
    void titles.then((stop) => stop());
  };
}
