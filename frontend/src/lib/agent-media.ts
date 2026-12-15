import { open } from "@tauri-apps/plugin-dialog";
import type { AgentAttachment } from "../../../types/agents";
import { agentPathBlocked, saveAgentMedia } from "./agent-client";
import { workspaceProjects } from "./stores/projects";
import { fileName, joinPath, relativeTo } from "./paths";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_PASTED_BYTES = 32 * 1024 * 1024;

const MEDIA: Record<string, { kind: "image" | "video"; mime: string }> = {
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

export type AgentMedia = AgentAttachment & {
  id: string;
  /** Object URL for a pasted or dropped image. Null for a path chosen from disk. */
  previewUrl: string | null;
  /** Retained while undo can restore a revoked preview. */
  previewFile?: File;
  mentionToken?: string;
};

export function releasePreview(url: string | null) {
  if (url) URL.revokeObjectURL(url);
}

export function mediaInfo(path: string) {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  const extension = dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
  return MEDIA[extension] ?? null;
}

export function mediaExtensions() {
  return Object.keys(MEDIA);
}

export async function pickMediaPaths() {
  const picked = await open({
    multiple: true,
    title: "Attach images or videos",
    filters: [{ name: "Images and videos", extensions: mediaExtensions() }],
  });
  if (!picked) return [];
  return (Array.isArray(picked) ? picked : [picked]).filter((path): path is string => typeof path === "string" && path.trim().length > 0);
}

export function clipboardMediaFiles(data: DataTransfer | null) {
  if (!data) return [];
  const files: File[] = [];
  const seen = new Set<string>();
  const add = (file: File | null) => {
    if (!file) return;
    const key = `${file.name}\0${file.size}\0${file.type}\0${filePath(file) ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    files.push(file);
  };
  for (const file of data.files) add(file);
  for (const item of data.items) {
    if (item.kind === "file") add(item.getAsFile());
  }
  return files;
}

/** A path from the explorer is project-relative. A dialog or drop path is absolute. */
export async function mediaFromPath(project: string | null, path: string): Promise<{ media: Omit<AgentMedia, "id"> } | { error: string }> {
  const absolute = absoluteMediaPath(project, path);
  const info = mediaInfo(absolute);
  if (!info) return { error: `${fileName(absolute) || "That file"} is not an image or video.` };
  if (project) {
    const relative = relativeTo(project, absolute);
    const workspace = workspaceProjects(project);
    if (relative || workspace) {
      const reason = await agentPathBlocked(project, workspace ? absolute : relative!).catch(() => null);
      if (reason) return { error: reason };
    }
  }
  return {
    media: {
      name: fileName(absolute),
      mime: info.mime,
      kind: info.kind,
      path: absolute,
      previewUrl: null,
    },
  };
}

export async function mediaFromFile(project: string | null, file: File): Promise<{ media: Omit<AgentMedia, "id"> } | { error: string }> {
  const named = file.name || nameFromMime(file.type);
  const info = mediaInfo(named) ?? infoFromMime(file.type);
  if (!info) return { error: `${fileName(named) || "That file"} is not an image or video.` };
  if (info.kind === "image" && file.size > MAX_IMAGE_BYTES) {
    return { error: `${fileName(named)} is larger than 20 MB.` };
  }
  const existing = filePath(file);
  if (!existing && file.size > MAX_PASTED_BYTES) {
    return { error: `${fileName(named)} is larger than 32 MB. Choose the file instead.` };
  }
  const previewUrl = info.kind === "image" ? URL.createObjectURL(file) : null;
  const previewFile = previewUrl ? file : undefined;
  try {
    if (existing) {
      const found = await mediaFromPath(project, existing);
      if ("error" in found) {
        releasePreview(previewUrl);
        return found;
      }
      return { media: { ...found.media, previewUrl, previewFile } };
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const saved = await saveAgentMedia(fileName(named) || `pasted.${info.kind === "image" ? "png" : "mp4"}`, info.mime, bytesToBase64(bytes));
    return { media: { ...saved, previewUrl, previewFile } };
  } catch (caught) {
    releasePreview(previewUrl);
    const message = caught instanceof Error ? caught.message : String(caught);
    return { error: message || "Could not attach that file." };
  }
}

function absoluteMediaPath(project: string | null, path: string) {
  if (!project || isAbsolute(path)) return path;
  return joinPath(project, path);
}

function isAbsolute(path: string) {
  return path.startsWith("\\\\") || path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
}

function filePath(file: File) {
  const path = (file as File & { path?: string }).path;
  const trimmed = path?.trim();
  return trimmed ? trimmed : null;
}

function infoFromMime(mime: string) {
  const found = Object.values(MEDIA).find((item) => item.mime === mime);
  return found ?? null;
}

function nameFromMime(mime: string) {
  const info = infoFromMime(mime);
  if (!info) return "attachment";
  const extension = Object.entries(MEDIA).find(([, item]) => item.mime === mime)?.[0] ?? (info.kind === "image" ? "png" : "mp4");
  return `pasted.${extension}`;
}

function bytesToBase64(bytes: Uint8Array) {
  const chunk = 0x8000;
  let binary = "";
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}
