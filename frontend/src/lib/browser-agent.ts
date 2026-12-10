import { listen } from "@tauri-apps/api/event";
import { browserAddress, BROWSER_TAB_LIMIT, markBrowserLocation } from "./browser-address";
import { browserReply } from "./browser-client";
import { activeTabOf, tabTitle, useEditor, type BrowserEditorTab } from "./stores/editor";

type BrowserRequest = {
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

function describe(tab: BrowserEditorTab, activeId: string | null) {
  return { key: tab.key, url: tab.url, title: tabTitle(tab), active: tab.id === activeId };
}

function runRequest(request: BrowserRequest) {
  const editor = useEditor.getState();
  const url = request.url?.trim() ?? "";
  const key = request.key?.trim() ?? "";
  if (request.action === "list") {
    const active = activeTabOf(editor);
    return { tabs: browserTabs().map((tab) => describe(tab, active?.id ?? null)) };
  }
  if (request.action === "open") {
    if (browserTabs().length >= BROWSER_TAB_LIMIT) {
      throw new Error(`Close a browser tab first. ${BROWSER_TAB_LIMIT} are already open.`);
    }
    const id = editor.openBrowser(url);
    const tab = id ? useEditor.getState().tabs[id] : undefined;
    if (!id || tab?.kind !== "browser") throw new Error("That address cannot be opened.");
    return describe(tab, tab.id);
  }
  if (request.action === "navigate") {
    const current = key ? tabByKey(key) : focusedBrowser();
    if (!current) {
      if (browserTabs().length >= BROWSER_TAB_LIMIT) {
        throw new Error(`Close a browser tab first. ${BROWSER_TAB_LIMIT} are already open.`);
      }
      const id = editor.openBrowser(url);
      const tab = id ? useEditor.getState().tabs[id] : undefined;
      if (!id || tab?.kind !== "browser") throw new Error("That address cannot be opened.");
      return describe(tab, tab.id);
    }
    if (!editor.setBrowser(current.id, { url })) throw new Error("That address cannot be opened.");
    const group = useEditor.getState().groups.find((item) => item.tabs.includes(current.id));
    useEditor.getState().activate(current.id, group?.id);
    const next = useEditor.getState().tabs[current.id];
    if (next?.kind !== "browser") throw new Error("That browser tab is not open.");
    return describe(next, next.id);
  }
  if (request.action === "show") {
    const current = key ? tabByKey(key) : focusedBrowser();
    if (!current) throw new Error("That browser tab is not open.");
    const group = useEditor.getState().groups.find((item) => item.tabs.includes(current.id));
    useEditor.getState().activate(current.id, group?.id);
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
  const requests = listen<BrowserRequest>("browser-request", (event) => {
    const request = event.payload;
    try {
      const result = runRequest(request);
      void browserReply(request.id, result, null);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "The browser request failed.";
      void browserReply(request.id, null, message);
    }
  });
  const popups = listen<{ url: string }>("browser-popup", (event) => {
    const url = event.payload.url;
    if (browserAddress(url) === null) return;
    if (browserTabs().length >= BROWSER_TAB_LIMIT) return;
    useEditor.getState().openBrowser(url);
  });
  const locations = listen<{ label: string; url: string }>("browser-location", (event) => {
    const key = event.payload.label.startsWith("browser-") ? event.payload.label.slice("browser-".length) : "";
    const tab = tabByKey(key);
    if (!tab) return;
    const address = browserAddress(event.payload.url);
    if (!address || address === tab.url) return;
    markBrowserLocation(key, address);
    useEditor.getState().setBrowser(tab.id, { url: address });
  });
  const titles = listen<{ label: string; title: string }>("browser-title", (event) => {
    const key = event.payload.label.startsWith("browser-") ? event.payload.label.slice("browser-".length) : "";
    const tab = tabByKey(key);
    if (!tab) return;
    useEditor.getState().setBrowser(tab.id, { title: event.payload.title });
  });
  return () => {
    void requests.then((stop) => stop());
    void popups.then((stop) => stop());
    void locations.then((stop) => stop());
    void titles.then((stop) => stop());
  };
}
