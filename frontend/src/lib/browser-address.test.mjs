import assert from "node:assert/strict";
import test from "node:test";
import {
  BROWSER_ZOOM_STEP,
  DEFAULT_BROWSER_ZOOM,
  MAX_BROWSER_ZOOM,
  MIN_BROWSER_ZOOM,
  browserAddressBarTarget,
  clampBrowserZoom,
} from "./browser-address.ts";

test("the address bar searches DuckDuckGo and navigates to recognized addresses", () => {
  for (const query of ["tauri", "C++ & Rust #日本語", "site:example.com", "2026"]) {
    const target = new URL(browserAddressBarTarget(`  ${query}  `));
    assert.equal(target.origin, "https://duckduckgo.com");
    assert.equal(target.searchParams.get("q"), query);
  }

  assert.equal(browserAddressBarTarget("example.com/docs"), "https://example.com/docs");
  assert.equal(browserAddressBarTarget("http://intranet"), "http://intranet/");
  assert.equal(browserAddressBarTarget("localhost:3000/docs"), "http://localhost:3000/docs");
  assert.equal(browserAddressBarTarget("127.0.0.1:3000"), "http://127.0.0.1:3000/");
  assert.equal(browserAddressBarTarget("localhost:1421"), null);
  assert.equal(browserAddressBarTarget("file:///example.txt"), null);
  assert.equal(browserAddressBarTarget("javascript:alert(1)"), null);
  assert.equal(browserAddressBarTarget("   "), "");
});

test("clampBrowserZoom snaps to steps and clamps within bounds", () => {
  assert.equal(DEFAULT_BROWSER_ZOOM, 100);
  assert.equal(BROWSER_ZOOM_STEP, 10);
  assert.equal(clampBrowserZoom(100), 100);
  assert.equal(clampBrowserZoom(114), 110);
  assert.equal(clampBrowserZoom(116), 120);
  assert.equal(clampBrowserZoom(10), MIN_BROWSER_ZOOM);
  assert.equal(clampBrowserZoom(350), MAX_BROWSER_ZOOM);
  assert.equal(clampBrowserZoom(Number.NaN), DEFAULT_BROWSER_ZOOM);
  assert.equal(clampBrowserZoom(Number.POSITIVE_INFINITY), DEFAULT_BROWSER_ZOOM);
});
