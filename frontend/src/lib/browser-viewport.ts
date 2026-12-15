import type { BrowserViewport, BrowserEnvironment } from "../../../types/git";

function phone(id: string, name: string, width: number, height: number,
  style: BrowserEnvironment["style"], top: number, bottom: number) {
  return { id, name, width, height, style, top, bottom, group: "Phones",
    platform: style === "punch" ? "android" as const : "ios" as const };
}
function screen(id: string, name: string, width: number, height: number, tablet = false) {
  return { id, name, width, height, group: tablet ? "Tablets" : "Desktop",
    style: "none" as const, platform: "tablet" as const, top: 24, bottom: 20 };
}
export const devices = [
  phone("iphone-se","iPhone SE",375,667,"none",20,0),
  phone("iphone-16e","iPhone 16e",390,844,"notch",47,34),
  phone("iphone-16","iPhone 16",393,852,"island",59,34),
  phone("iphone-16-plus","iPhone 16 Plus",430,932,"island",59,34),
  phone("iphone-16-pro","iPhone 16 Pro",402,874,"island",62,34),
  phone("iphone-16-pro-max","iPhone 16 Pro Max",440,956,"island",62,34),
  phone("pixel-9","Pixel 9",412,923,"punch",32,24),
  phone("galaxy-s24","Galaxy S24",360,780,"punch",32,24),
  phone("small","Small phone",320,568,"none",20,0),
  phone("phone","Phone",375,667,"none",20,0),
  phone("modern","Modern phone",390,844,"notch",47,34),
  phone("large","Large phone",430,932,"island",59,34),
  phone("android","Android phone",412,915,"punch",32,24),
  screen("ipad-mini","iPad mini",744,1133,true),
  screen("ipad-air","iPad Air",820,1180,true),
  screen("ipad-pro","iPad Pro 13",1032,1376,true),
  screen("small-tablet","Small tablet",768,1024,true),
  screen("tablet","Tablet",820,1180,true),
  screen("large-tablet","Large tablet",1024,1366,true),
  screen("laptop","Laptop",1280,800),
  screen("laptop-wide","Laptop HD",1366,768),
  screen("desktop","Desktop",1440,900),
  screen("full-hd","Full HD",1920,1080),
];
export function profile(p: BrowserViewport) {
  return devices.find(d => d.id === p.presetId)
    ?? devices.find(d => d.name === p.presetId && (d.width === p.width || d.width === p.height));
}
export function mobile(p: BrowserViewport) {
  return Math.min(p.width, p.height) < 768 && profile(p)?.group !== "Desktop";
}
export function normalize(p: BrowserViewport): BrowserViewport {
  if (mobile(p)) return p;
  const { width, height, scale, presetId } = p;
  return { width, height, scale, presetId };
}
export function preset(id: string, width: number, height: number): BrowserViewport {
  const d = devices.find(item => item.id === id);
  return normalize({ presetId: d?.id ?? null, width: d?.width ?? dimension(width),
    height: d?.height ?? dimension(height), scale: "fit", cutout: d ? d.style !== "none" : true,
    homeBar: d ? d.bottom > 0 : true, installed: false, keyboard: false });
}
export function environment(p: BrowserViewport): BrowserEnvironment | undefined {
  const d = profile(p) ?? devices.find(d => d.id === p.sourceId && d.group !== "Desktop");
  const options = mobile(p);
  if (!options && d?.group !== "Tablets") return;
  const platform = d?.platform ?? "ios";
  const installed = options && !!p.installed;
  const keyboard = options && !!p.keyboard;
  const cutout = options && !!p.cutout;
  const homeBar = options && !!p.homeBar;
  const landscape = p.width > p.height;
  const inset = cutout ? d?.top || 59 : installed ? 20 : 0;
  const side = landscape && cutout ? inset : 0;
  return { platform, cutout, homeBar, installed, keyboard,
    style: !cutout ? "none" : d && d.style !== "none" ? d.style : "island",
    top: landscape ? 0 : inset, left: side, right: side,
    bottom: homeBar ? landscape ? 21 : d?.bottom || 34 : 0,
    pixelRatio: platform === "tablet" || d?.id === "iphone-se" ? 2 : 3 };
}
export function dimension(value: number) {
  return Number.isFinite(value) ? Math.min(4096, Math.max(100, Math.round(value))) : 100;
}
export function rotate(p: BrowserViewport) {
  return { ...p, width: p.height, height: p.width };
}
export function customSize(p: BrowserViewport, dims: Partial<Pick<BrowserViewport, "width" | "height">>) {
  return normalize({ ...p, ...dims, sourceId: profile(p)?.id ?? p.sourceId, presetId: null });
}
export function resize(p: BrowserViewport, dx: number, dy: number, scale: number): BrowserViewport {
  return customSize(p, { width: dimension(p.width + dx / scale), height: dimension(p.height + dy / scale) });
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
