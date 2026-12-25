import { normalizePath } from "./tree";

const WINDOWS = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);

/** Matches the backend's `index::project_key`: forward slashes, lowercased on Windows. */
export function projectKey(path: string) {
  if (typeof path !== "string") {
    return "";
  }
  const slashed = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return WINDOWS ? slashed.toLowerCase() : slashed;
}

/** Persistent ownership is distinct from the path used for native file operations. */
export const projectOwners = new Map<string, string>();

export function projectOwner(path: string) {
  const key = projectKey(path);
  return projectOwners.get(key) ?? key;
}

export function sameProject(left: string, right: string) {
  return projectKey(left) === projectKey(right);
}

export function separatorOf(path: string) {
  return path.includes("\\") ? "\\" : "/";
}

/** Joins a project folder and a forward-slash relative path using the folder's separator. */
export function joinPath(root: string, relative: string) {
  if (!relative) {
    return root;
  }
  const separator = separatorOf(root);
  const tail = relative.replaceAll("/", separator).replaceAll("\\", separator);
  return root.endsWith(separator) ? `${root}${tail}` : `${root}${separator}${tail}`;
}

export function isAbsolutePath(path: string) {
  return path.startsWith("\\\\") || path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
}

export function filePath(root: string, path: string) {
  return isAbsolutePath(path) ? path : joinPath(root, path);
}

/** Forward-slash path of `path` inside `root`, or null when it is outside. */
export function relativeTo(root: string, path: string) {
  if (typeof root !== "string" || typeof path !== "string" || !root || !path) {
    return null;
  }
  const base = normalizePath(root);
  const full = normalizePath(path);
  if (!base || !full) {
    return null;
  }
  if (full === base) {
    return "";
  }
  if (!full.startsWith(`${base}\\`)) {
    return null;
  }
  return path
    .slice(root.replace(/[\\/]+$/, "").length + 1)
    .replaceAll("\\", "/");
}

export function fileName(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function dirName(path: string) {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index < 0 ? "" : path.slice(0, index);
}

export function extension(path: string) {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg", "avif"]);

export function isImagePath(path: string) {
  return IMAGE_EXTENSIONS.has(extension(path));
}

export function isPdfPath(path: string) {
  return extension(path) === "pdf";
}

export function isExcalidrawPath(path: string) {
  return extension(path) === "excalidraw";
}

/** The innermost repository holding a project file, with the file's path inside that repository. */
export function repoForPath(repos: string[], project: string, relative: string) {
  const full = filePath(project, relative);
  let best: { repo: string; path: string } | null = null;
  for (const repo of repos) {
    const inside = relativeTo(repo, full);
    if (inside && (!best || repo.length > best.repo.length)) {
      best = { repo, path: inside };
    }
  }
  return best;
}

export function newId(prefix: string) {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2);
  return `${prefix}-${random}`;
}
