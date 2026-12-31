type Point = { clientX: number; clientY: number };

export function archiveGesture(start: Point, end: Point) {
  const x = Math.abs(end.clientX - start.clientX);
  const y = Math.abs(end.clientY - start.clientY);
  if (Math.max(x, y) < 10) return "tap";
  return x >= 64 && x >= 2 * y ? "archive" : "drag";
}

export function beginArchivePress(start: Point & { pointerId: number }, onHold: () => void) {
  const timer = setTimeout(onHold, 500);
  function cancel() {
    clearTimeout(timer);
  }
  return {
    pointerId: start.pointerId,
    cancel,
    move(point: Point) {
      const gesture = archiveGesture(start, point);
      if (gesture !== "tap") cancel();
      return gesture;
    },
  };
}
