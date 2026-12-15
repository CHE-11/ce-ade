import { invoke } from "./performance/ipc";

export type BrowserBounds = { x: number; y: number; width: number; height: number };

type Placement = BrowserBounds & { visible: boolean };
type Page = {
  opened?: Promise<void>;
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
    page.applied = { ...bounds, visible: true };
  }, error => {
    page.opened = undefined;
    throw error;
  });
  return page.opened;
}

// Native layout runs on a blocking thread pool. Serialize changes per page
// and replace superseded positions while an earlier request is in flight.
export function browserLayout(label: string, bounds: BrowserBounds, visible: boolean) {
  const page = pages.get(label);
  if (!page?.opened) return Promise.resolve();
  page.pending = { ...bounds, visible };
  if (!page.moving) {
    page.moving = page.opened.then(async () => {
      while (page.pending) {
        const next: Placement = page.pending;
        page.pending = undefined;
        const last = page.applied;
        if (last?.visible === next.visible && (!visibleAtDifferentBounds(last, next))) continue;
        try {
          await invoke<void>("browser_layout", { label, ...next });
          page.applied = next;
        } catch (error) {
          page.applied = undefined;
          console.error(error);
        }
      }
    }).catch(() => { page.pending = undefined; }).finally(() => {
      page.moving = undefined;
      const pending = page.pending;
      if (pending) void browserLayout(label, pending, pending.visible);
    });
  }
  return page.moving;
}

function visibleAtDifferentBounds(last: Placement, next: Placement) {
  return next.visible && (last.x !== next.x || last.y !== next.y ||
    last.width !== next.width || last.height !== next.height);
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

export function browserPick(label: string) {
  return invoke<BrowserElement | null>("browser_pick", { label });
}

export function browserPickCancel(label: string) {
  return invoke<void>("browser_pick_cancel", { label });
}

export type BrowserTabSnapshot = {
  key: string;
  url: string;
  title: string;
  active: boolean;
};

export function browserSyncTabs(tabs: BrowserTabSnapshot[]) {
  return invoke<void>("browser_sync_tabs", { tabs }).catch(() => undefined);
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
      return browserClose(label);
    }).catch(console.error);
  });
}
