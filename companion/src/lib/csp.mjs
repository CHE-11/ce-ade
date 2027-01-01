import { createHash } from "node:crypto";

/**
 * Builds and injects a static Content-Security-Policy `<meta>` tag for one exported HTML document.
 * DigitalOcean static sites have no custom response headers, so each document pins its own inline
 * hydration scripts by SHA-256 hash and restricts network access to `'self'` and the relay `wss:` origin.
 *
 * @param {string} html
 * @param {string} relay
 * @returns {string}
 */
export function injectCsp(html, relay) {
  const origin = new URL(relay);
  if (origin.protocol !== "https:" || origin.origin !== relay) {
    throw Error("CSP requires an exact HTTPS relay origin.");
  }
  if (html.includes('http-equiv="Content-Security-Policy"')) {
    throw Error("HTML already contains a Content-Security-Policy meta tag.");
  }
  const hashes = new Set();
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const [, attrs, body] = match;
    if (/\bsrc\s*=/i.test(attrs) || !body) continue;
    hashes.add("'sha256-" + createHash("sha256").update(body, "utf8").digest("base64") + "'");
  }
  const scripts = ["'self'", ...hashes].join(" ");
  const wsRelay = origin.origin.replace(/^https:/, "wss:");
  const policy = [
    "default-src 'none'",
    `script-src ${scripts}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${wsRelay}`,
    "media-src 'self' blob:",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  const anchor = '<meta charSet="utf-8"/>';
  const index = html.toLowerCase().indexOf(anchor.toLowerCase());
  if (index === -1) {
    throw Error("Expected <meta charSet=\"utf-8\"/> in exported HTML head.");
  }
  const end = index + anchor.length;
  return html.slice(0, end) + `<meta http-equiv="Content-Security-Policy" content="${policy}"/>` + html.slice(end);
}
