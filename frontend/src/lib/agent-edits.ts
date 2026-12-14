import type { ToolItem } from "./stores/agents";

export function reviewPath(path: string) {
  const normalized = path.replaceAll("\\", "/");
  if (normalized.startsWith("/") || normalized.includes(":")) return null;
  const parts = normalized.split("/").filter((part) => part && part !== ".");
  return parts.includes("..") ? null : parts.join("/");
}

export function editedPaths(item: ToolItem) {
  const paths = new Set<string>();
  for (const content of item.content) {
    if (content.type === "diff" && content.path) paths.add(content.path);
  }
  const input = item.rawInput;
  const args = input && typeof input === "object" ? input as Record<string, unknown> : {};
  if (["edit", "delete", "move", "write", "create"].includes(item.toolKind)) {
    for (const location of item.locations) paths.add(location.path);
    for (const key of ["path", "file_path", "filePath", "oldPath", "newPath", "destination"]) {
      const value = args[key];
      if (typeof value === "string" && value) paths.add(value);
    }
  }
  const patch = typeof input === "string" ? input : args.patch ?? args.input;
  if (typeof patch === "string" && patch.trimStart().startsWith("*** Begin Patch")) {
    for (const match of patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) {
      paths.add(match[1].trim());
    }
  }
  return [...paths];
}

/** Some providers send paths only on the initial call, then replace content with a status message. */
export function mergeToolEdits(previous: ToolItem | null, next: ToolItem) {
  if (!previous) return;
  const paths = new Set(next.content.filter((entry) => entry.type === "diff").map((entry) => entry.path));
  const retained = previous.content.filter((entry) => entry.type === "diff" && !paths.has(entry.path));
  if (retained.length) next.content = [...retained, ...next.content];
  const locations = new Set(next.locations.map((location) => location.path));
  const missing = previous.locations.filter((location) => !locations.has(location.path));
  if (missing.length) next.locations = [...missing, ...next.locations];
}
