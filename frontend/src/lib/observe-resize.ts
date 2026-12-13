export function observeResize(element: Element, callback: () => void) {
  let frame = 0;
  const observer = new ResizeObserver(() => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      callback();
    });
  });
  observer.observe(element);
  return () => {
    observer.disconnect();
    if (frame) cancelAnimationFrame(frame);
  };
}
