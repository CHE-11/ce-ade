let pointers = 0;
let wheelAt = 0;
let keyboardAt = -Infinity;
let installed = false;

/** True while a pointer button is down or the wheel moved in the last moment. */
export function inputBusy() {
  return pointers > 0 || performance.now() - wheelAt < 120 || performance.now() - keyboardAt < 120;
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

/** Runs `work` now, or once the pointer and wheel have settled. */
export function runWhenIdle(work: () => void) {
  if (!inputBusy()) {
    work();
    return () => {};
  }
  const deadline = performance.now() + 1000;
  const timer = window.setInterval(() => {
    if (inputBusy() && performance.now() < deadline) return;
    window.clearInterval(timer);
    work();
  }, 40);
  return () => window.clearInterval(timer);
}
