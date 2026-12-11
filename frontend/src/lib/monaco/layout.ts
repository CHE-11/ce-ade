type LayoutTarget = {
  layout(dimension?: { width: number; height: number }): void;
};

/**
 * Lays a Monaco editor out from its host size.
 * `automaticLayout` observes the editor itself and loops when a scrollbar appears.
 */
export function watchEditorSize(instance: LayoutTarget, host: HTMLElement) {
  let frame = 0;
  let width = 0;
  let height = 0;
  let previous = 0;
  let flips = 0;

  const apply = () => {
    frame = 0;
    const nextWidth = host.clientWidth;
    const nextHeight = host.clientHeight;
    if (nextWidth < 1 || nextHeight < 1) return;
    if (nextWidth === width && nextHeight === height) {
      flips = 0;
      return;
    }
    const signature = nextWidth * 100000 + nextHeight;
    if (signature === previous) {
      flips += 1;
      if (flips > 2) return;
    } else {
      flips = 0;
    }
    previous = width * 100000 + height;
    width = nextWidth;
    height = nextHeight;
    instance.layout({ width, height });
  };

  const observer = new ResizeObserver(() => {
    if (frame) return;
    frame = requestAnimationFrame(apply);
  });
  observer.observe(host);
  apply();
  return () => {
    if (frame) cancelAnimationFrame(frame);
    observer.disconnect();
  };
}
