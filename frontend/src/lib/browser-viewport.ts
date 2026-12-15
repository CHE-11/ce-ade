import type { BrowserViewport } from "../../../types/git";

export const devices: [string, string, number, number][] = [
  ["Phones", "Small phone", 320, 568], ["Phones", "Phone", 375, 667],
  ["Phones", "Modern phone", 390, 844], ["Phones", "Large phone", 430, 932],
  ["Phones", "Android phone", 412, 915], ["Tablets", "Small tablet", 768, 1024],
  ["Tablets", "Tablet", 820, 1180], ["Tablets", "Large tablet", 1024, 1366],
  ["Desktop", "Laptop", 1366, 768], ["Desktop", "Desktop", 1440, 900],
  ["Desktop", "Full HD", 1920, 1080],
];
export function dimension(value: number) {
  return Number.isFinite(value) ? Math.min(4096, Math.max(100, Math.round(value))) : 100;
}
export function rotate(p: BrowserViewport) {
  return { ...p, width: p.height, height: p.width };
}
export function resize(p: BrowserViewport, dx: number, dy: number, scale: number): BrowserViewport {
  return { ...p, presetId: null, width: dimension(p.width + dx / scale), height: dimension(p.height + dy / scale) };
}

// A centered preview grows on both sides. Once it fills the canvas its
// leading edge stays at the margin, so only the trailing edge moves.
export function dragDistance(size: number, available: number, delta: number) {
  const space = Math.max(0, available - 24);
  const edge = Math.max(size, (space + size) / 2) + delta;
  return (edge >= space ? edge : 2 * edge - space) - size;
}
export function frame(p: BrowserViewport, w: number, h: number) {
  const scale = p.scale === "fit" ? Math.max(0.001, Math.min(1, (w - 24) / p.width, (h - 24) / p.height)) : p.scale;
  const width = p.width * scale, height = p.height * scale;
  return { scale, width, height, left: Math.max(12, (w - width) / 2), top: Math.max(12, (h - height) / 2) };
}
