const listeners = new Set<() => void>();
let timer = 0;

function tick() {
  for (const listener of listeners) listener();
}

function sync() {
  window.clearInterval(timer);
  if (document.hidden || !listeners.size) return;
  timer = window.setInterval(tick, 1000);
  tick();
}

export function onSecond(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", sync);
    sync();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      document.removeEventListener("visibilitychange", sync);
      window.clearInterval(timer);
    }
  };
}
