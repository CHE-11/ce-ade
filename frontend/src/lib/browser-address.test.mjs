import assert from "node:assert/strict";
import test from "node:test";
import {
  BROWSER_ZOOM_STEP,
  DEFAULT_BROWSER_ZOOM,
  MAX_BROWSER_ZOOM,
  MIN_BROWSER_ZOOM,
  clampBrowserZoom,
} from "./browser-address.ts";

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
