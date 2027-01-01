import { dirName, fileName, isImagePath } from "./paths";
import type { TranscriptItem } from "./stores/agents";

/** `path` is read inside `root`. */
export type ChatImageFile = { root: string; path: string; name: string };

/** Clipboard images use PNG at the source resolution, independent of the thumbnail size. */
export function chatImagePng(image: HTMLImageElement) {
  return new Promise<Blob>((resolve, reject) => {
    const canvas = image.ownerDocument.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Cannot draw image");
    context.drawImage(image, 0, 0);
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Cannot encode PNG")), "image/png");
  });
}

/**
 * The file on this computer an image in a reply points to. `null` for a web address and for
 * anything that is not a local image. Saved screenshots can use `file:///C:/….png`.
 */
export function chatImageFile(src: string | undefined, project: string | null, windows = WINDOWS): ChatImageFile | null {
  if (!src) return null;
  const file = /^file:/i.test(src);
  // A drive letter looks like a scheme, but the sanitizer has removed those already.
  if (!file && /^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(src)) return null;
  let path: string;
  try {
    if (file) {
      const url = new URL(src);
      // Opening a path on another computer would send it the user's Windows sign-in.
      if (url.host) return null;
      path = decodeURIComponent(url.pathname);
    } else path = decodeURIComponent(src.replace(/[?#].*$/, ""));
  } catch {
    return null;
  }
  if (path.includes("\0") || !isImagePath(path)) return null;
  if (!file) return project ? { root: project, path: path.replace(/^(?:\.[\\/])+/, ""), name: fileName(path) } : null;
  if (windows) {
    path = path.slice(1);
    if (!/^[a-z]:[\\/](?![\\/])/i.test(path)) return null;
  } else if (/^\/[\\/]/.test(path)) return null;
  // Keep the slash: `C:` alone means the current folder of that drive.
  return { root: `${dirName(path)}/`, path: fileName(path), name: fileName(path) };
}

const WINDOWS = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);

// Saved screenshots can appear on a line of their own with `)` escaped in the address.
const IMAGE_LINE = /^!\[(?:\\.|[^\]\\])*\]\((file:(?:\\.|[^)\\\s])+)\)$/gim;

/** Addresses of the local images in one message, in order. */
export function chatImageSources(text: string) {
  return Array.from(text.matchAll(IMAGE_LINE), (match) => match[1].replace(/\\(.)/g, "$1"));
}

/** Images of a finished run that its final reply does not show. A repeated image counts once. */
export function runImages(items: readonly TranscriptItem[], start: number, end: number, summaryIndex: number) {
  const summary = items[summaryIndex];
  const shown = new Set(summary?.kind === "message" ? chatImageSources(summary.text) : []);
  const found = new Set<string>();
  for (let index = start; index < end; index += 1) {
    const item = items[index];
    if (index === summaryIndex) continue;
    const sources = item.kind === "message" ? chatImageSources(item.text) : item.kind === "tool" ? item.images : undefined;
    for (const src of sources ?? []) if (!shown.has(src)) found.add(src);
  }
  return [...found];
}
