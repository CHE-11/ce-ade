let pointers = 0;
let wheelAt = 0;
let keyboardAt = -Infinity;
let installed = false;

export function pointerDown() {
  return pointers > 0;
}
export function inputBusy() {
  return pointerDown() || performance.now() - wheelAt < 120 || performance.now() - keyboardAt < 120;
}

export function installInputGate() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const down = () => {
    pointers += 1;
  };
  const up = () => {
    pointers = Math.max(0, pointers - 1);
  };
  window.addEventListener("pointerdown", down, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", up, true);
  window.addEventListener("keydown", () => { keyboardAt = performance.now(); }, true);
  window.addEventListener("input", () => { keyboardAt = performance.now(); }, true);
  window.addEventListener("blur", () => { pointers = 0; });
  window.addEventListener("wheel", () => {
    wheelAt = performance.now();
  }, { capture: true, passive: true });
}

// FIFO with one shared wake-up. An expired job gets one turn under
// continuous input, never a burst of all overdue work.
const queue = new Set<{ work: () => void; deadline: number }>();
let timer = 0;

function disarmIfEmpty() {
  if (queue.size || !timer) return;
  window.clearInterval(timer);
  timer = 0;
}

function drain() {
  const start = performance.now();
  const busy = inputBusy();
  try {
    for (const job of queue) {
      if (busy && job.deadline > start) break;
      queue.delete(job);
      job.work();
      if (busy || performance.now() - start >= 2) break;
    }
  } finally {
    disarmIfEmpty();
  }
}

export function runWhenIdle(work: () => void) {
  const job = { work, deadline: performance.now() + 1000 };
  queue.add(job);
  if (!timer) timer = window.setInterval(drain, 20);
  return () => {
    queue.delete(job);
    disarmIfEmpty();
  };
}
