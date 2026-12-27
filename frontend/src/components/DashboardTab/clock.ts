import { useCallback, useSyncExternalStore } from "react";

type Clock = { now: number; timer: number; listeners: Set<() => void> };
const clocks = new Map<number, Clock>();

function subscribe(period: number, listener: () => void) {
  let clock = clocks.get(period);
  if (!clock) {
    const created: Clock = {
      now: Date.now(),
      listeners: new Set(),
      timer: window.setInterval(() => {
        if (document.hidden) return;
        created.now = Date.now();
        for (const notify of created.listeners) notify();
      }, period),
    };
    clock = created;
    clocks.set(period, clock);
  }
  const { listeners, timer } = clock;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    window.clearInterval(timer);
    clocks.delete(period);
  };
}

const idle = new Map<number, number>();

/** The current time, updated every `period` ms. Everything on the same period shares one timer and changes together. */
export function useClock(period: number) {
  return useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(period, listener), [period]),
    () => {
      const now = clocks.get(period)?.now ?? idle.get(period);
      if (now !== undefined) return now;
      // Rendering reads the time before the timer exists. It must get the same answer until then.
      const started = Date.now();
      idle.set(period, started);
      queueMicrotask(() => idle.delete(period));
      return started;
    },
  );
}
