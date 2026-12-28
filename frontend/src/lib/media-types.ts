import { extension } from "./paths";

export const MEDIA: Record<string, { kind: "image" | "video"; mime: string }> = {
  png: { kind: "image", mime: "image/png" },
  jpg: { kind: "image", mime: "image/jpeg" },
  jpeg: { kind: "image", mime: "image/jpeg" },
  gif: { kind: "image", mime: "image/gif" },
  webp: { kind: "image", mime: "image/webp" },
  bmp: { kind: "image", mime: "image/bmp" },
  avif: { kind: "image", mime: "image/avif" },
  ico: { kind: "image", mime: "image/x-icon" },
  svg: { kind: "image", mime: "image/svg+xml" },
  heic: { kind: "image", mime: "image/heic" },
  heif: { kind: "image", mime: "image/heif" },
  mp4: { kind: "video", mime: "video/mp4" },
  m4v: { kind: "video", mime: "video/mp4" },
  webm: { kind: "video", mime: "video/webm" },
  mov: { kind: "video", mime: "video/quicktime" },
  mkv: { kind: "video", mime: "video/x-matroska" },
  avi: { kind: "video", mime: "video/x-msvideo" },
  mpeg: { kind: "video", mime: "video/mpeg" },
  mpg: { kind: "video", mime: "video/mpeg" },
  ogv: { kind: "video", mime: "video/ogg" },
  wmv: { kind: "video", mime: "video/x-ms-wmv" },
};

export function mediaInfo(path: string) {
  const ext = extension(path);
  return Object.hasOwn(MEDIA, ext) ? MEDIA[ext] : null;
}
