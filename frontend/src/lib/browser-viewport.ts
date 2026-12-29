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
  phone("pixel-9","Pixel 9",412,923,"punch",58,24),
  phone("galaxy-s24","Galaxy S24",360,780,"punch",34,15),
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
  return p.width > 0 && p.height > 0 && Math.min(p.width, p.height) < 768 && profile(p)?.group !== "Desktop";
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
  // Known screens keep their physical safe area even when decorations are hidden.
  const screen = d ?? devices.find(item => item.width === Math.min(p.width,p.height)
    && item.height === Math.max(p.width,p.height));
  const tablet = screen ? screen.platform === "tablet" : !cutout && homeBar;
  const top = screen?.top ?? (tablet ? 24 : cutout ? 59 : 20);
  const bottom = screen?.bottom ?? (tablet ? 20 : homeBar ? 34 : 0);
  const portrait = { top, bottom, left: 0, right: 0 };
  const zero = { top: 0, bottom: 0, left: 0, right: 0 };
  const rotated = tablet ? portrait
    : screen?.style === "punch" ? { top: screen.id === "galaxy-s24" ? 30 : 0, bottom, left: top, right: 0 }
    : screen?.style === "none" || (!screen && !cutout) ? zero
    : { top: 0, bottom: bottom ? 21 : 0, left: top, right: top };
  return { platform, cutout, homeBar, installed, keyboard, landscape,
    style: !cutout ? "none" : screen && screen.style !== "none" ? screen.style : "island",
    ...(installed ? landscape ? rotated : portrait : zero),
    topMax: installed ? Math.max(top, rotated.top) : 0,
    bottomMax: installed ? Math.max(bottom, rotated.bottom) : 0,
    leftMax: installed ? rotated.left : 0, rightMax: installed ? rotated.right : 0,
    pixelRatio: platform === "tablet" || d?.id === "iphone-se" ? 2 : 3 };
}
export function dimension(value: number) {
  return Number.isFinite(value) ? Math.min(4096, Math.max(100, Math.round(value))) : 100;
}
export function rotate(p: BrowserViewport) {
  return { ...p, width: p.height, height: p.width };
}

/** Validate tool input before opening the inspector or changing a tab. */
export function requestedPreview(current: BrowserViewport | null, options: Record<string, unknown>) {
  const { preset: id, width, height, orientation, scale, ...flags } = options;
  if (!Object.keys(options).length) throw new Error("Specify a preset, dimensions or a preview change.");
  let next = current;
  if (id !== undefined) {
    if (id === "full") {
      if (Object.keys(options).length !== 1) throw new Error("Use preset full alone to reset.");
      return null;
    }
    const device = devices.find(d => d.id === id);
    if (!device) throw new Error("Unknown preset. Use list_browser_devices for device IDs.");
    if (width !== undefined || height !== undefined) throw new Error("Choose a preset or custom dimensions.");
    next = preset(device.id, device.width, device.height);
  } else if (width !== undefined || height !== undefined) {
    if (typeof width !== "number" || typeof height !== "number" ||
        dimension(width) !== width || dimension(height) !== height) {
      throw new Error("Pass both width and height as integers from 100 to 4096.");
    }
    next = preset("responsive", width, height);
  }
  if (!next) throw new Error("Choose a preset or custom dimensions first.");
  if (orientation !== undefined) {
    if (orientation !== "portrait" && orientation !== "landscape") throw new Error("Invalid orientation.");
    if ((orientation === "landscape") !== (next.width > next.height)) next = rotate(next);
  }
  if (scale !== undefined) {
    if (scale !== "fit" && (typeof scale !== "number" || ![.25, .5, .75, 1, 1.25, 1.5].includes(scale))) {
      throw new Error("Invalid preview scale.");
    }
    next = { ...next, scale };
  }
  for (const [field, value] of Object.entries(flags)) {
    if (!["installed", "keyboard", "homeBar", "cutout"].includes(field) || typeof value !== "boolean") {
      throw new Error("Expected boolean installed, keyboard, homeBar or cutout options.");
    }
    if (!mobile(next)) throw new Error("These options require a mobile preview.");
  }
  return { ...next, ...flags };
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
