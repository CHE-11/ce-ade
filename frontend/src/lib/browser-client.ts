import { invoke } from "./performance/ipc";

import { browserCapabilities, browserInspector, browserSurfaceLayout } from "./git-client";
import { beginOpening, dockingIssue, finishOpening, forgetDock, getDock, isOpening, updateDock } from "./browser-devtools";
import { environment, requestedPreview } from "./browser-viewport";
import type { BrowserSurfaceBounds as BrowserBounds, BrowserSurfaceLayout, BrowserViewport } from "../../../types/git";
export type { BrowserBounds };

// A floating host adopts the existing native page without opening its URL.
export function adoptBrowser(label: string) {
  pages.set(label, { opened: Promise.resolve() });
}

export function discardLostBrowser(label: string) {
  pages.delete(label);
  forgetDock(label);
}
export function hasBrowser(label: string) { return Boolean(pages.get(label)?.opened); }

const detached = new Set<string>();
export function setDetached(label: string, value: boolean) {
  if (value) detached.add(label);
  else detached.delete(label);
  const page = pages.get(label);
  if (page) {
    page.pending = undefined;
    page.applied = undefined;
  }
  window.dispatchEvent(new Event("browser-host-change"));
}
export function isDetached(label: string) { return detached.has(label); }
export function subscribeHost(listener: () => void) {
  window.addEventListener("browser-host-change", listener);
  return () => window.removeEventListener("browser-host-change", listener);
}

let revision = Date.now() * 1000;
type Placement = Omit<BrowserSurfaceLayout, "revision">;
type Page = {
  opened?: Promise<void>;
  keepRendering?: boolean;
  background?: boolean;
  applied?: Placement;
  pending?: Placement;
  moving?: Promise<void>;
  layoutError?: unknown;
};
const pages = new Map<string, Page>();

export function browserOpen(label: string, url: string, bounds: BrowserBounds) {
  const page: Page = pages.get(label) ?? {};
  if (page.opened) return page.opened;
  pages.set(label, page);
  page.background = bounds === OFFSCREEN;
  page.opened = invoke<void>("browser_open", { label, url, ...bounds }).then(() => {
    page.applied = { page: bounds, visible: true, inspector: null, viewport: null, zoom: 1 };
  }, error => {
    page.opened = undefined;
    throw error;
  });
  return page.opened;
}

const OFFSCREEN = { x: -4096, y: -4096, width: 1280, height: 800 };

function backgroundLayout(label: string, zoom: number): Placement {
  const preview = getDock(label).preview;
  if (!preview) return { page: OFFSCREEN, visible: true, inspector: null, viewport: null, zoom };
  const { width, height } = preview;
  const scale = preview.scale === "fit" ? 1 : preview.scale;
  return {
    page: { x: -8192, y: -8192, width: width * scale, height: height * scale },
    viewport: { width, height, scale, x: 0, y: 0, environment: environment(preview) },
    visible: true, inspector: null, zoom,
  };
}

/** A hidden native webview can suspend rendering. Keep agent pages offscreen
 * until the editor places them, and reuse any page already on display. */
export async function prepareAgentBrowser(label: string, url: string) {
  const existing = hasBrowser(label);
  const opened = browserOpen(label, url, OFFSCREEN);
  const page = pages.get(label)!;
  page.keepRendering = true;
  await opened;
  if (page.moving) await page.moving;
  if (page.applied?.visible === false && !page.moving) {
    await browserLayout(label, OFFSCREEN, false, null, null, page.applied.zoom);
  }
  return existing;
}

// Native layout runs on a blocking thread pool. Serialize changes per page
// and replace superseded positions while an earlier request is in flight.
export function browserLayout(label: string, bounds: BrowserBounds, visible: boolean, inspector: Placement['inspector'] = null, viewport: Placement['viewport'] = null, zoom = 1) {
  const page = pages.get(label);
  if (isDetached(label) || !page?.opened) return Promise.resolve();
  page.background = !visible && page.keepRendering;
  page.pending = page.background
    ? backgroundLayout(label, page.applied?.zoom ?? zoom)
    : { page: bounds, visible, inspector, viewport, zoom };
  if (!page.moving) {
    page.moving = page.opened.then(async () => {
      while (page.pending) {
        const next: Placement = page.pending;
        page.pending = undefined;
        const last = page.applied;
        if (JSON.stringify(last) === JSON.stringify(next)) continue;
        try {
          await browserSurfaceLayout(label, { ...next, revision: ++revision });
          page.applied = next;
          page.layoutError = undefined;
        } catch (error) {
          page.applied = undefined;
          page.layoutError = error;
          window.dispatchEvent(new CustomEvent('browser-layout-error', { detail: { label, error } }));
        }
      }
    }).catch(() => { page.pending = undefined; }).finally(() => {
      page.moving = undefined;
      const pending = page.pending;
      if (pending) void browserLayout(label, pending.page, pending.visible, pending.inspector, pending.viewport, pending.zoom);
    });
  }
  return page.moving;
}

export async function openBrowserDock(label: string, nativeFallback?: () => Promise<void>) {
  const dock = getDock(label);
  if (dock.status === "ready") return;
  if (dock.status === "opening") throw new Error("DevTools are opening. Check status and retry.");
  const request = beginOpening(label);
  try {
    const capabilities = await browserCapabilities(label);
    if (!isOpening(label, request)) throw new Error("DevTools opening cancelled.");
    if (!capabilities.supported) {
      updateDock(label, { status: "closed", request: undefined });
      if (nativeFallback) return nativeFallback();
      throw new Error("Embedded DevTools require Windows.");
    }
    const issue = dockingIssue(capabilities);
    if (issue) throw new Error(issue);
    await browserInspector(label, true);
    if (!isOpening(label, request)) throw new Error("DevTools opening cancelled.");
    finishOpening(label, request);
  } catch (error) {
    finishOpening(label, request, error instanceof Error ? error.message : String(error));
    throw error;
  }
}

export async function closeBrowserDock(label: string) {
  updateDock(label, { status: "closed", preview: null, request: undefined, error: undefined });
  await browserInspector(label, false);
}

/** Visible tabs place themselves after React commits the toolbar change.
 * Background tabs have no mounted surface to drive the native layout. */
async function syncAgentPreview(label: string, preview: BrowserViewport | null) {
  const page = pages.get(label);
  if (!page || isDetached(label)) throw new Error("Return the browser tab to the editor first.");
  if (page.moving) await page.moving;
  if (page.background) {
    await browserLayout(label, OFFSCREEN, false);
  } else {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    if (page.moving) await page.moving;
  }
  if (page.layoutError) throw page.layoutError;
  const applied = page.applied?.viewport;
  if (pages.get(label) !== page || isDetached(label) || getDock(label).preview !== preview ||
      applied?.width !== preview?.width || applied?.height !== preview?.height ||
      JSON.stringify(applied?.environment) !== JSON.stringify(preview ? environment(preview) : undefined)) {
    throw new Error("The preview changed or was not applied. Check DevTools status and retry.");
  }
}

export async function controlPreview(label: string, action: "viewport" | "devtools", options: Record<string, unknown>) {
  if (isDetached(label)) throw new Error("Return the browser tab to the editor first.");
  if (action === "viewport") {
    const preview = requestedPreview(getDock(label).preview, options);
    if (preview) await openBrowserDock(label);
    updateDock(label, { preview });
    try {
      await syncAgentPreview(label, preview);
    } catch (error) {
      if (pages.has(label) && getDock(label).preview === preview) {
        updateDock(label, { preview: null });
        if (pages.get(label)?.background) await browserLayout(label, OFFSCREEN, false);
      }
      throw error;
    }
  } else if (options.command === "open") {
    await openBrowserDock(label);
  } else if (options.command === "close") {
    await closeBrowserDock(label);
    await syncAgentPreview(label, null);
  } else if (options.command !== "status") {
    throw new Error("Choose status, open or close.");
  }
  const capabilities = await browserCapabilities(label);
  const { status, preview, error } = getDock(label);
  return { status, capabilities, preview, error, environment: preview && environment(preview) };
}

export function browserNavigate(label: string, url: string) {
  return invoke<void>("browser_navigate", { label, url });
}

export function browserReload(label: string) {
  return invoke<void>("browser_reload", { label });
}

export function browserZoom(label: string, zoom: number) {
  const page = pages.get(label);
  if (!page?.opened) return Promise.resolve();
  return page.opened
    .catch(() => undefined)
    .then(() => {
      if (pages.get(label) !== page || !page.opened) return;
      return invoke<void>("browser_zoom", { label, zoom });
    });
}

export function browserClose(label: string) {
  return invoke<void>("browser_close", { label });
}

export function browserReply(id: string, result: unknown, error: string | null) {
  return invoke<void>("browser_reply", { id, result, error });
}

export function browserOpenExternal(url: string) {
  return invoke<void>("browser_open_external", { url });
}

export type BrowserElement = {
  name: string;
  role: string;
  selector: string;
  text: string;
  html: string;
  url: string;
  title: string;
};

export function browserDevtools(label: string) {
  return invoke<void>("browser_devtools", { label });
}

export type PickedPage = BrowserElement & import("../../../types/git").PageSelection;

export function browserPick(label: string, screenshot = false, full = false) {
  return invoke<PickedPage | null>("browser_pick", { label, screenshot, full });
}

export function browserPickCancel(label: string) {
  return invoke<void>("browser_pick_cancel", { label });
}

import { projectOwners, projectKey } from "./paths";

export type BrowserTabSnapshot = {
  key: string;
  url: string;
  title: string;
  active: boolean;
};

export function browserSyncTabs(tabs: (BrowserTabSnapshot & { project: string })[]) {
  const snapshots = tabs.map(tab => ({ ...tab, projectId: projectOwners.get(projectKey(tab.project)) }));
  return invoke<void>("browser_sync_tabs", { tabs: snapshots }).catch(() => undefined);
}

const owners = new Map<string, number>();
const closing = new Set<string>();

/** Keeps the native page alive while a tab moves between groups. */
export function retainBrowser(label: string) {
  owners.set(label, (owners.get(label) ?? 0) + 1);
  closing.delete(label);
}

export function releaseBrowser(label: string) {
  const next = (owners.get(label) ?? 1) - 1;
  if (next > 0) {
    owners.set(label, next);
    return;
  }
  owners.delete(label);
  closing.add(label);
  queueMicrotask(() => {
    if (!closing.has(label) || (owners.get(label) ?? 0) > 0) return;
    closing.delete(label);
    const page = pages.get(label);
    if (!page) return;
    void Promise.allSettled([page.opened, page.moving]).then(() => {
      if (owners.has(label) || pages.get(label) !== page) return;
      pages.delete(label);
      forgetDock(label);
      return browserClose(label);
    }).catch(console.error);
  });
}
