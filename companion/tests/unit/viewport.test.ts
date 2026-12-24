import { expect, it, vi } from "vitest";
import { focusComposerOnTap, viewportBounds, viewportHeight } from "../../src/hooks/useMobileViewport";

it("focuses on the first touch tap without asking WebKit to reveal the composer", () => {
  const focus = vi.fn();
  const ownerDocument = { activeElement: null as HTMLTextAreaElement | null };
  const field = { focus, ownerDocument } as unknown as HTMLTextAreaElement;
  const tap = { currentTarget: field, pointerType: "touch", isPrimary: true } as const;
  focusComposerOnTap({ ...tap, pointerType: "mouse" });
  focusComposerOnTap({ ...tap, isPrimary: false });
  expect(focus).not.toHaveBeenCalled();
  focusComposerOnTap(tap);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  ownerDocument.activeElement = field;
  focusComposerOnTap(tap);
  expect(focus).toHaveBeenCalledTimes(1);
});

it("tracks keyboard opening and closing even at non-unit viewport scale", () => {
  const bounds = (height: number) =>
    viewportBounds(810, viewportHeight({ height, scale: 1.25 }), 0, true);
  expect(bounds(648).keyboard).toBe(false);
  expect(bounds(360)).toEqual({ height: 450, top: 0, keyboard: true });
  expect(bounds(648).height).toBeNull();
});

it("uses the full CSS viewport at 80% scale and after blur with a stale measurement", () => {
  const height = viewportHeight({ height: 810, scale: 0.8 });
  expect(viewportBounds(810, height, 0, true)).toEqual({ height: null, top: 0, keyboard: false });
  expect(viewportBounds(810, 648, 0, false).height).toBeNull();
});

it("tracks keyboard overlap separately from panning and browser chrome", () => {
  expect(viewportBounds(810, 450, 35.6, true)).toEqual({ height: 450, top: 36, keyboard: true });
  expect(viewportBounds(810, 450, 0, false).keyboard).toBe(false);
  expect(viewportBounds(810, 744, -3, true)).toEqual({ height: null, top: 0, keyboard: false });
});

it("keeps the shell anchored during overscroll and bounds keyboard panning", () => {
  expect(viewportBounds(810, 810, 42, false).top).toBe(0);
  expect(viewportBounds(810, 780, 30, true).top).toBe(0);
  expect(viewportBounds(810, 460, -15, true).top).toBe(0);
  expect(viewportBounds(810, 460, 400, true).top).toBe(350);
  expect(viewportBounds(810, 460, 350, false).top).toBe(0);
});
