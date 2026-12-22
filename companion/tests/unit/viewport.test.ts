import { expect, it } from "vitest";
import { viewportBounds } from "../../src/hooks/useMobileViewport";

it("tracks keyboard overlap separately from panning and browser chrome", () => {
  expect(viewportBounds(810, 450, 35.6, true)).toEqual({ height: 450, top: 36, keyboard: true });
  expect(viewportBounds(810, 450, 0, false).keyboard).toBe(false);
  expect(viewportBounds(810, 744, -3, true)).toEqual({ height: 744, top: 0, keyboard: false });
});

it("keeps the shell anchored during overscroll and bounds keyboard panning", () => {
  expect(viewportBounds(810, 810, 42, false).top).toBe(0);
  expect(viewportBounds(810, 780, 30, true).top).toBe(0);
  expect(viewportBounds(810, 460, -15, true).top).toBe(0);
  expect(viewportBounds(810, 460, 400, true).top).toBe(350);
  expect(viewportBounds(810, 460, 350, false).top).toBe(0);
});
