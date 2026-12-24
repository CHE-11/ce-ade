import type { BrowserCapabilities, BrowserViewport } from "../../../types/git";

export function dockingIssue({ enabled, reopen }: BrowserCapabilities) {
  if (reopen) return "Close and reopen this tab to apply your debugging preference.";
  if (!enabled) return "Enable Embedded developer tools in Settings > Browser, then reopen this tab.";
}

export type BrowserHistory = { pages: string[]; index: number };
export type Dock = {
  history?: BrowserHistory;
  status: "closed" | "opening" | "ready" | "error";
  ratio: number;
  inspectorZoom?: number;
  preview: BrowserViewport | null;
  error?: string;
  request?: symbol;
};
const docks = new Map<string, Dock>();
const subscribers = new Set<() => void>();
export function subscribeDock(listener: () => void) {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}
export function getDock(label: string): Dock {
  if (!docks.has(label)) docks.set(label, { status: "closed", ratio: 0.62, preview: null });
  return docks.get(label)!;
}
export function updateDock(label: string, patch: Partial<Dock>) {
  if (!docks.has(label)) return;
  docks.set(label, { ...getDock(label), ...patch });
  subscribers.forEach(listener => listener());
}
export function beginOpening(label: string) {
  const request = Symbol(label);
  updateDock(label, { status: "opening", request, error: undefined });
  return request;
}
export function isOpening(label: string, request: symbol) {
  const dock = docks.get(label);
  return dock?.status === "opening" && dock.request === request;
}
export function finishOpening(label: string, request: symbol, error?: string) {
  if (!isOpening(label, request)) return;
  updateDock(label, { status: error ? "error" : "ready", request: undefined, error });
}
export function forgetDock(label: string) { docks.delete(label); }
export function split(width: number, ratio: number) {
  const available = Math.max(0, width - 8);
  return Math.round(Math.min(Math.max(available * ratio, Math.min(220, available / 2)), available - Math.min(260, available / 2)));
}
