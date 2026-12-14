type Subscription = { callback: () => void; active: boolean };
const targets = new Map<Element, Set<Subscription>>();
const pending = new Set<Subscription>();
let observer: ResizeObserver | undefined;
let frame: number | undefined;

function deliver() {
  frame = undefined;
  const batch = Array.from(pending);
  pending.clear();
  for (const entry of batch) {
    if (!entry.active) continue;
    try { entry.callback(); } catch (error) { console.error(error); }
  }
}

export function observeResize(element: Element, callback: () => void) {
  observer ??= new ResizeObserver(entries => {
    for (const { target } of entries) {
      targets.get(target)?.forEach(subscription => pending.add(subscription));
    }
    if (pending.size && frame === undefined) frame = requestAnimationFrame(deliver);
  });
  let subscribers = targets.get(element);
  if (!subscribers) {
    subscribers = new Set();
    targets.set(element, subscribers);
    observer.observe(element);
  }
  const subscription = { callback, active: true };
  subscribers.add(subscription);
  return () => {
    if (!subscription.active) return;
    subscription.active = false;
    pending.delete(subscription);
    subscribers.delete(subscription);
    if (!subscribers.size) {
      targets.delete(element);
      observer?.unobserve(element);
    }
    if (!targets.size) {
      observer?.disconnect();
      observer = undefined;
    }
    if (!pending.size && frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
  };
}
