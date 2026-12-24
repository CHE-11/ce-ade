import { useLayoutEffect, useRef } from "react";
import { useInstalledMobileApp } from "./useInstalledMobileApp";

// On touch, pointerup precedes the compatibility mouse events that focus the
// field. WebKit skips its zoom-to-reveal step for preventScroll focus. Keep
// the default tap action for native caret placement and text selection.
export function focusComposerOnTap({
  currentTarget: field, pointerType, isPrimary,
}: Pick<React.PointerEvent<HTMLTextAreaElement>, "currentTarget" | "pointerType" | "isPrimary">) {
  if (pointerType === "touch" && isPrimary && field.ownerDocument.activeElement !== field) {
    field.focus({ preventScroll: true });
  }
}

export function viewportHeight(viewport: Pick<VisualViewport, "height" | "scale">) {
  // Measure keyboard occlusion in unzoomed pixels so a pinch alone can't
  // trigger keyboard mode or freeze subsequent keyboard resize events.
  return viewport.height * Math.max(1, viewport.scale || 1);
}

export function viewportBounds(resting: number, height: number, offset: number, focused: boolean) {
  const keyboard = focused && resting - height > 120;
  return {
    // Let CSS track the full dynamic viewport unless the keyboard covers it.
    height: keyboard ? Math.round(height) : null,
    // Ignore elastic page motion. Only keyboard panning can move the fixed shell.
    top: keyboard ? Math.max(0, Math.min(Math.round(offset), Math.round(resting) - Math.round(height))) : 0,
    keyboard,
  };
}

export function useMobileViewport() {
  const { installed, active } = useInstalledMobileApp();
  const shell = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = shell.current;
    if (!root) return;
    const viewport = window.visualViewport;
    let resting = window.innerHeight;
    let frame = 0;
    const update = () => {
      const focused = !!document.activeElement?.matches("input,textarea,[contenteditable=true]");
      const height = viewport ? viewportHeight(viewport) : window.innerHeight;
      if (!focused) resting = Math.max(window.innerHeight, height);
      const box = viewportBounds(resting, height, viewport?.offsetTop ?? 0, focused);
      if (box.height === null) root.style.removeProperty("--view");
      else root.style.setProperty("--view", box.height + "px");
      root.style.setProperty("--top", box.top + "px");
      root.dataset.keyboard = String(box.keyboard);
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    const rotate = () => {
      resting = window.innerHeight;
      schedule();
    };
    const events = ["resize", "focusin", "focusout", "pageshow"];
    events.forEach((event) => window.addEventListener(event, schedule));
    window.addEventListener("orientationchange", rotate);
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    update();
    return () => {
      cancelAnimationFrame(frame);
      events.forEach((event) => window.removeEventListener(event, schedule));
      window.removeEventListener("orientationchange", rotate);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
    };
  }, []);
  return { shell, installed, active };
}
