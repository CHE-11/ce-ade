import { listen } from "@tauri-apps/api/event";
import { browserAddress, browserLabel, BROWSER_TAB_LIMIT, markBrowserLocation, newBrowserKey } from "./browser-address";
import { sameProject } from "./paths";
import { controlPreview, prepareAgentBrowser, browserNavigate, releaseBrowser, retainBrowser, browserReload, browserReply, browserSyncTabs, type BrowserTabSnapshot } from "./browser-client";
import { savedBrowsers, saveBackgroundBrowser, activeTabOf, tabTitle, useEditor, type BrowserEditorTab } from "./stores/editor";
import type { BrowserRequest } from "../../../types/git";
import { devices, mobile } from "./browser-viewport";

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
export function retainPage(project: string, key: string) {
  if (owners.has(key)) return;
  owners.set(key, project);
  retainBrowser(browserLabel(key));
}

function releasePage(key: string) {
  if (owners.delete(key)) releaseBrowser(browserLabel(key));
}

async function runRequest({ project, action, key, url, options = {} }: BrowserRequest) {
  if (!project) throw new Error("Browser project missing. Start a new agent session.");
  if (action === "devices") {
    return { devices: devices.map(({ id, name, group, width, height }) => ({
      id, name, group, width, height, mobileOptions: mobile({ presetId: id, width, height, scale: "fit" }),
    })) };
  }
  const editor = useEditor.getState();
  const live = isVisibleProject(project);
  const { tabs, active } = live
    ? { tabs: browserTabs(), active: activeTabOf(editor)?.id ?? null }
    : savedBrowsers(project);
  if (action === "list") return { tabs: tabs.map(tab => describe(tab, active)) };

  const current = key ? tabs.find(tab => tab.key === key)
    : live ? focusedBrowser() : tabs.find(tab => tab.id === active) ?? tabs[0];
  if (key && !current) throw new Error("That browser tab is not open in this project.");
  if (action === "close") {
    if (!key || !current) throw new Error("That browser tab is not open.");
    editor.dropSavedTabs(project, [current.id]);
    return { key };
  }

  let tab = current;
  if (action === "open" || action === "navigate") {
    const address = browserAddress(url ?? "");
    if (!address) throw new Error("That address cannot be opened.");
    if (action === "open" || !current) {
      if (tabs.length >= BROWSER_TAB_LIMIT) {
        throw new Error(`Close a browser tab first. ${BROWSER_TAB_LIMIT} are already open.`);
      }
      if (live) {
        const id = editor.openBrowser(address, { group: preferredBrowserGroup(), background: true });
        const opened = useEditor.getState().tabs[id];
        if (opened?.kind !== "browser") throw new Error("That address cannot be opened.");
        tab = opened;
      } else {
        tab = saveBackgroundBrowser(project, { kind: "browser", key: newBrowserKey(), id: "", url: address, title: "" });
      }
    } else if (current.url !== address) {
      if (live) {
        // The bridge drives navigation even before BrowserTab has ever been visible.
        // Suppress a second navigation from its URL effect when mounted.
        markBrowserLocation(current.key, address);
        editor.setBrowser(current.id, { url: address });
        tab = { ...current, url: address };
      } else {
        tab = saveBackgroundBrowser(project, { ...current, url: address });
      }
    }
  } else if (!["show", "reload", "devtools", "viewport"].includes(action)) {
    throw new Error("Unknown browser request.");
  }

  if (!tab?.url) throw new Error("That browser tab is not open.");
  const label = browserLabel(tab.key);
  retainPage(project, tab.key);
  const existing = await prepareAgentBrowser(label, tab.url);
  if (action === "devtools" || action === "viewport") {
    return { key: tab.key, ...await controlPreview(label, action, options) };
  }
  if (existing && (action === "reload" || (action === "navigate" && current?.url === tab.url))) {
    await browserReload(label);
  } else if (existing && action === "navigate") {
    await browserNavigate(label, tab.url);
  }
  return describe(tab, active);
}

/** Serve agent requests without changing the user's editor selection. */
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
    void locations.then((stop) => stop());
    void titles.then((stop) => stop());
  };
}
