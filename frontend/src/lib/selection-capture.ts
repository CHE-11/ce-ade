import type { PickRect, WindowSelection } from "../../../types/git";
import type { PickedPage } from "./browser-client";

export type PickSource = "dev" | "desktop" | { label: string };
export type Capture = { image: string; bounds: PickRect; rect?: PickRect | null };

export function desktopContext(pick: WindowSelection) {
  const { image, process, title, originX: x, originY: y, windowWidth: width, windowHeight: height } = pick.capture;
  const bounds = { x, y, width, height };
  const rect = pick.crop;
  const text = "[Windows UI] " + JSON.stringify({
    process, title, bounds, point: [pick.x, pick.y], elementBounds: pick.rect, crop: rect,
    accessibilityPath: pick.tree.slice().reverse(),
  }) + "\n";
  return { text, capture: { image, bounds, rect } };
}

export function pageContext(page: PickedPage) {
  const { selector, name, role, title, tree, rect, viewport, styles, image } = page;
  const url = new URL(page.url);
  const context = {
    url: url.origin + url.pathname, selector, name, role, title, html: "",
    text: JSON.stringify({ domPath: tree.slice().reverse(), rect, crop: page.crop, viewport, styles }),
  };
  const capture = image ? { image, bounds: { x: 0, y: 0, ...viewport }, rect: page.crop ?? rect } : null;
  return { context, capture };
}

// Map CSS pixels or virtual desktop coordinates into the actual PNG dimensions.
export function cropBounds(capture: Capture, width: number, height: number, full: boolean) {
  const { bounds, rect } = capture;
  if (full) return { x: 0, y: 0, width, height };
  if (!rect || !(rect.width > 0 && rect.height > 0 && bounds.width > 0 && bounds.height > 0)) {
    throw new Error("No element bounds. Try another element or choose the full view.");
  }
  const sx = width / bounds.width;
  const sy = height / bounds.height;
  const x = Math.max(0, Math.floor((rect.x - bounds.x) * sx));
  const y = Math.max(0, Math.floor((rect.y - bounds.y) * sy));
  const right = Math.min(width, Math.ceil((rect.x + rect.width - bounds.x) * sx));
  const bottom = Math.min(height, Math.ceil((rect.y + rect.height - bounds.y) * sy));
  if (!(right > x && bottom > y)) throw new Error("The selected element is outside the captured view.");
  return { x, y, width: right - x, height: bottom - y };
}

export async function selectionFile(capture: Capture, full: boolean) {
  const image = new Image();
  image.src = "data:image/png;base64," + capture.image;
  await image.decode();
  const { x, y, width, height } = cropBounds(capture, image.naturalWidth, image.naturalHeight, full);
  const canvas = document.createElement("canvas");
  canvas.id = "selection-capture";
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not prepare screenshot.");
  ctx.drawImage(image, x, y, width, height, 0, 0, width, height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not encode screenshot.");
  return new File([blob], (full ? "window-" : "element-") + Date.now() + ".png", { type: "image/png" });
}
