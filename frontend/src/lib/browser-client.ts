import { invoke } from "@tauri-apps/api/core";

export type BrowserBounds = { x: number; y: number; width: number; height: number };

export function browserOpen(label: string, url: string, bounds: BrowserBounds) {
  return invoke<void>("browser_open", { label, url, ...bounds });
}

export function browserLayout(label: string, bounds: BrowserBounds, visible: boolean) {
  return invoke<void>("browser_layout", { label, ...bounds, visible });
}

export function browserNavigate(label: string, url: string) {
  return invoke<void>("browser_navigate", { label, url });
}

export function browserReload(label: string) {
  return invoke<void>("browser_reload", { label });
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
    void browserClose(label);
  });
}
