import { invoke } from "./performance/ipc";

import { browserSurfaceLayout } from "./git-client";
import { forgetDock } from "./browser-devtools";
import type { BrowserSurfaceBounds as BrowserBounds, BrowserSurfaceLayout } from "../../../types/git";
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
  applied?: Placement;
  pending?: Placement;
  moving?: Promise<void>;
};
const pages = new Map<string, Page>();

export function browserOpen(label: string, url: string, bounds: BrowserBounds) {
  const page: Page = pages.get(label) ?? {};
  if (page.opened) return page.opened;
  pages.set(label, page);
  page.opened = invoke<void>("browser_open", { label, url, ...bounds }).then(() => {
    page.applied = { page: bounds, visible: true, inspector: null, viewport: null, zoom: 1 };
  }, error => {
    page.opened = undefined;
    throw error;
  });
  return page.opened;
}

const OFFSCREEN = { x: -4096, y: -4096, width: 1280, height: 800 };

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
    await browserLayout(label, OFFSCREEN, true);
  }
  return existing;
}

// Native layout runs on a blocking thread pool. Serialize changes per page
// and replace superseded positions while an earlier request is in flight.
export function browserLayout(label: string, bounds: BrowserBounds, visible: boolean, inspector: Placement['inspector'] = null, viewport: Placement['viewport'] = null, zoom = 1) {
  const page = pages.get(label);
  if (isDetached(label) || !page?.opened) return Promise.resolve();
  page.pending = !visible && page.keepRendering
    ? { page: OFFSCREEN, visible: true, inspector: null, viewport: null, zoom }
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
        } catch (error) {
          page.applied = undefined;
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
