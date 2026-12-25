import { expect, it } from "vitest";
import { archiveGesture } from "../../src/lib/archive-swipe";

it("distinguishes horizontal archive swipes from taps, short drags and scrolling", () => {
  const start = { clientX: 120, clientY: 200 };
  const move = (x: number, y: number) =>
    archiveGesture(start, { clientX: 120 + x, clientY: 200 + y });
  expect(move(3, -5)).toBe("tap");
  expect(move(-44, 0)).toBe("drag");
  expect(move(70, 120)).toBe("drag");
  expect(move(-80, -60)).toBe("drag");
  expect(move(-64, 8)).toBe("archive");
  expect(move(90, -10)).toBe("archive");
});
