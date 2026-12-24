const APP_PORTS = new Set([1421, 1421]);
const BLOCKED_HOSTS = new Set(["tauri.localhost", "ipc.localhost", "asset.localhost"]);

/** How many browser tabs one window will keep open. */
export const BROWSER_TAB_LIMIT = 12;

export const DEFAULT_BROWSER_ZOOM = 80;
export const DEFAULT_DEVTOOLS_ZOOM = 90;
export const MIN_BROWSER_ZOOM = 50;
export const MAX_BROWSER_ZOOM = 200;
export const BROWSER_ZOOM_STEP = 10;

export function clampBrowserZoom(value: number) {
  if (!Number.isFinite(value)) return DEFAULT_BROWSER_ZOOM;
  const stepped = Math.round(value / BROWSER_ZOOM_STEP) * BROWSER_ZOOM_STEP;
  return Math.min(MAX_BROWSER_ZOOM, Math.max(MIN_BROWSER_ZOOM, stepped));
}

function hasScheme(value: string) {
  const index = value.indexOf(":");
  if (index <= 0) return false;
  const scheme = value.slice(0, index);
  const rest = value.slice(index + 1);
  if (!/^[a-z]+$/i.test(scheme)) return false;
  if (rest.startsWith("//")) return true;
  return ["http", "https", "file", "javascript", "data", "tauri", "asset", "about"].includes(scheme.toLowerCase());
}

function looksLikeLoopback(value: string) {
  const hostPort = value.split("/")[0] ?? "";
  const host = hostPort.startsWith("[")
    ? (hostPort.slice(1).split("]")[0] ?? "")
    : (hostPort.split(":")[0] ?? "");
  const normalized = host.toLowerCase().replace(/\.$/, "");
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1" || normalized === "0.0.0.0";
}

/**
 * A page the in-app browser can load.
 * An empty string is a blank tab. `null` means the address is refused.
 */
export function browserAddress(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/[\u0000-\u001f\s]/.test(trimmed)) return null;
  const withScheme = hasScheme(trimmed) ? trimmed : `${looksLikeLoopback(trimmed) ? "http" : "https"}://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (!host || BLOCKED_HOSTS.has(host)) return null;
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0";
  if (loopback && APP_PORTS.has(port)) return null;
  return parsed.href;
}

/** Resolve typed addresses and search terms from the browser's address bar. */
export function browserAddressBarTarget(raw: string): string | null {
  const input = raw.trim();
  if (!input || hasScheme(input)) return browserAddress(input);

  const authority = input.split(/[/?#]/, 1)[0];
  const looksLikeAddress = !/\s/.test(input) && (
    looksLikeLoopback(input) ||
    /^(?:[^.\s:]+\.)+[^.\s:]+\.?(?::\d+)?$/.test(authority) ||
    /^(?:\[[\da-f:.]+\](?::\d+)?|[\w-]+:\d+)$/i.test(authority)
  );
  if (looksLikeAddress) return browserAddress(input);

  const search = new URL("https://duckduckgo.com/");
  search.searchParams.set("q", input);
  return search.href;
}

export function newBrowserKey() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `b${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function browserLabel(key: string) {
  return `browser-${key}`;
}

const echoed = new Set<string>();

/** The webview reported this URL, so the tab should not navigate to it again. */
export function markBrowserLocation(key: string, url: string) {
  echoed.add(`${key}\0${url}`);
}

export function consumeBrowserLocation(key: string, url: string) {
  return echoed.delete(`${key}\0${url}`);
}
