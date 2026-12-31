import { afterEach, expect, it, vi } from "vitest";
import { archiveGesture, beginArchivePress } from "../../src/lib/archive-swipe";

afterEach(() => {
  vi.useRealTimers();
});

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

const origin = { pointerId: 1, clientX: 120, clientY: 200 };

it("requests confirmation once on a steady hold, allowing slight movement", () => {
  vi.useFakeTimers();
  const confirm = vi.fn();
  const press = beginArchivePress(origin, confirm);
  press.move({ clientX: 123, clientY: 195 });
  vi.advanceTimersByTime(499);
  expect(confirm).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(confirm).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1000);
  expect(confirm).toHaveBeenCalledOnce();
});

it("cancels the hold on release, scroll or swipe even if the pointer returns", () => {
  vi.useFakeTimers();
  const confirm = vi.fn();
  beginArchivePress(origin, confirm).cancel();
  const scroll = beginArchivePress(origin, confirm);
  expect(scroll.move({ clientX: 120, clientY: 210 })).toBe("drag");
  scroll.move(origin);
  const swipe = beginArchivePress(origin, confirm);
  expect(swipe.move({ clientX: 40, clientY: 200 })).toBe("archive");
  vi.advanceTimersByTime(1000);
  expect(confirm).not.toHaveBeenCalled();
});
