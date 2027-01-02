type DragCallbacks = {
  allowComposer?: boolean;
  move: (pointer: PointerEvent, overComposer: boolean) => void;
  stop: () => void;
  drop: (pointer: PointerEvent, composer: HTMLElement | null) => void;
};

/** WebView2 needs pointer tracking for drops between workbench panels. */
export function beginComposerDrag(
  start: Pick<PointerEvent, "pointerId" | "clientX" | "clientY">,
  handle: HTMLElement,
  callbacks: DragCallbacks,
) {
  const { pointerId, clientX, clientY } = start;
  let moved = false;
  let composer: HTMLElement | null = null;
  const composerAt = (event: PointerEvent) => callbacks.allowComposer === false ? null :
    document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-agent-composer]") ?? null;

  const stop = () => {
    composer?.removeAttribute("data-project-over");
    window.removeEventListener("blur", stop);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    window.removeEventListener("keydown", key, true);
    if (moved && handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    callbacks.stop();
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    if (!moved) {
      if (Math.hypot(event.clientX - clientX, event.clientY - clientY) < 5) return;
      moved = true;
      try {
        handle.setPointerCapture(pointerId);
      } catch {
        // Virtualized rows can unmount mid-drag.
      }
    }
    event.preventDefault();
    const next = composerAt(event);
    if (composer !== next) {
      composer?.removeAttribute("data-project-over");
      composer = next;
      composer?.setAttribute("data-project-over", "");
    }
    callbacks.move(event, Boolean(composer));
  };
  const finish = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    const commit = moved && event.type === "pointerup";
    const destination = commit ? composerAt(event) : null;
    stop();
    if (commit) callbacks.drop(event, destination);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    stop();
  };
  window.addEventListener("blur", stop);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", finish);
  window.addEventListener("pointercancel", finish);
  window.addEventListener("keydown", key, true);
  return stop;
}
