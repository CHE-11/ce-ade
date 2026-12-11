import { useCallback, useEffect, useRef, useState } from "react";

export const ZOOM_KEY = "ce-ade.font-zoom";
export const ZOOM_EVENT = "ce-ade-zoom";
export const DEFAULT_ZOOM = 100;
export const MIN_ZOOM = 60;
export const MAX_ZOOM = 160;
export const ZOOM_STEP = 10;

export const BASE_FONT_KEY = "ce-ade.base-font";
/** Root font at 100% text size. The text-size slider scales every font from this. */
export const DEFAULT_BASE_FONT = 12;
export const MIN_BASE_FONT = 8;
export const MAX_BASE_FONT = 32;

type ZoomChange = number | "reset";

export function clampZoom(value: number) {
  const stepped = Math.round(value / ZOOM_STEP) * ZOOM_STEP;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, stepped));
}

export function readZoom() {
  try {
    const raw = localStorage.getItem(ZOOM_KEY);
    if (raw === null) {
      return DEFAULT_ZOOM;
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      return DEFAULT_ZOOM;
    }
    return clampZoom(value);
  } catch {
    return DEFAULT_ZOOM;
  }
}

export function clampBaseFont(value: number) {
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_BASE_FONT;
  return Math.min(MAX_BASE_FONT, Math.max(MIN_BASE_FONT, Math.round(value)));
}

export function readBaseFont() {
  try {
    const raw = localStorage.getItem(BASE_FONT_KEY);
    if (raw === null) return DEFAULT_BASE_FONT;
    return clampBaseFont(Number(raw));
  } catch {
    return DEFAULT_BASE_FONT;
  }
}

export function applyZoom(percent: number, base = readBaseFont()) {
  document.documentElement.style.fontSize = `${(clampBaseFont(base) * percent) / 100}px`;
}

/** Multiplies a pixel setting by the base font and the text-size slider. The default base at 100% leaves the value unchanged. */
export function scaleByZoom(value: number, zoom = readZoom(), base = readBaseFont()) {
  return Math.round((value * clampBaseFont(base) * zoom) / DEFAULT_BASE_FONT) / 100;
}

export function scaledPx(value: number, zoom = readZoom()) {
  return `${scaleByZoom(value, zoom)}px`;
}

export function subscribeZoom(listener: (zoom: number) => void) {
  if (typeof window === "undefined") {
    return () => undefined;
  }
  const onZoom = (event: Event) => {
    const detail = (event as CustomEvent<number>).detail;
    if (typeof detail !== "number" || !Number.isFinite(detail)) {
      return;
    }
    listener(clampZoom(detail));
  };
  window.addEventListener(ZOOM_EVENT, onZoom);
  return () => window.removeEventListener(ZOOM_EVENT, onZoom);
}

/** The current status-bar zoom. Updates when the status bar or a saved text size changes it. */
export function useZoomLevel() {
  const [zoom, setZoom] = useState(readZoom);
  const [, setBase] = useState(readBaseFont);
  useEffect(
    () =>
      subscribeZoom((next) => {
        setZoom(next);
        setBase(readBaseFont());
      }),
    [],
  );
  return zoom;
}

/** Stores the base size and repaints fonts. The text-size percent stays where it is. */
export function publishBaseFont(size: number) {
  const next = clampBaseFont(size);
  try {
    localStorage.setItem(BASE_FONT_KEY, String(next));
  } catch {
    // Ignore quota and private-mode failures; the size still applies for this session.
  }
  applyZoom(readZoom(), next);
  window.dispatchEvent(new CustomEvent(ZOOM_EVENT, { detail: readZoom() }));
  return next;
}

function rememberZoom(percent: number) {
  try {
    localStorage.setItem(ZOOM_KEY, String(percent));
  } catch {
    // Ignore quota and private-mode failures; the size still applies for this session.
  }
  window.dispatchEvent(new CustomEvent(ZOOM_EVENT, { detail: percent }));
}

export function publishZoom(percent: number) {
  const next = clampZoom(percent);
  applyZoom(next);
  rememberZoom(next);
  return next;
}

function zoomChangeForKey(key: string): ZoomChange | null {
  if (key === "=" || key === "+" || key === "Add") {
    return ZOOM_STEP;
  }
  if (key === "-" || key === "_" || key === "Subtract") {
    return -ZOOM_STEP;
  }
  if (key === "0") {
    return "reset";
  }
  return null;
}

export function useFontZoom() {
  const [zoom, setZoom] = useState(readZoom);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const changeZoom = useCallback((change: ZoomChange) => {
    const next = change === "reset" ? DEFAULT_ZOOM : clampZoom(zoomRef.current + change);
    zoomRef.current = next;
    applyZoom(next);
    rememberZoom(next);
    setZoom(next);
  }, []);

  useEffect(() => {
    function onZoom(event: Event) {
      const detail = (event as CustomEvent<number>).detail;
      if (typeof detail !== "number" || !Number.isFinite(detail)) {
        return;
      }
      setZoom(clampZoom(detail));
    }

    window.addEventListener(ZOOM_EVENT, onZoom);
    return () => window.removeEventListener(ZOOM_EVENT, onZoom);
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((!event.ctrlKey && !event.metaKey) || event.altKey) {
        return;
      }
      const change = zoomChangeForKey(event.key);
      if (change === null) {
        return;
      }
      event.preventDefault();
      changeZoom(change);
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [changeZoom]);

  return {
    zoom,
    atMin: zoom <= MIN_ZOOM,
    atMax: zoom >= MAX_ZOOM,
    decrease: () => changeZoom(-ZOOM_STEP),
    increase: () => changeZoom(ZOOM_STEP),
    reset: () => changeZoom("reset"),
  };
}
