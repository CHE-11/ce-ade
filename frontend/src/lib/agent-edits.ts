import type { AcpToolLocation } from "../../../types/agents";
import type { ToolItem } from "./stores/agents";

/** Drops malformed tool locations whose path is missing or not a string. */
export function toolLocations(locations: unknown): AcpToolLocation[] {
  if (!Array.isArray(locations)) return [];
  const valid: AcpToolLocation[] = [];
  for (const entry of locations) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const path =
      typeof record.path === "string" ? record.path
      : typeof record.filePath === "string" ? record.filePath
      : typeof record.file_path === "string" ? record.file_path
      : null;
    if (!path) continue;
    valid.push(typeof record.line === "number" ? { path, line: record.line } : { path });
  }
  return valid;
}

export function reviewPath(path: string) {
  if (typeof path !== "string" || !path) return null;
  const normalized = path.replaceAll("\\", "/");
  if (normalized.startsWith("/") || normalized.includes(":")) return null;
  const parts = normalized.split("/").filter((part) => part && part !== ".");
  return parts.includes("..") ? null : parts.join("/");
}

function collectPatchPaths(source: string, paths: Set<string>) {
  // Some agents run apply_patch inside a code tool. Only inspect literal
  // patch arguments, never execute the wrapper or scan arbitrary tool output.
  const patches = source.trimStart().startsWith("*** Begin Patch")
    ? [source]
    : Array.from(source.matchAll(/\btools\.apply_patch\(\s*(["'`])(\*\*\* Begin Patch[\s\S]*?\*\*\* End Patch)\1\s*\)/g),
        match => match[2].replace(/\\r\\n|\\n/g, "\n"));
  for (const patch of patches) {
    for (const match of patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) {
      const path = match[1].trim();
      if (path && !path.includes("${")) paths.add(path);
    }
  }
}

export function editedPaths(item: ToolItem) {
  const paths = new Set<string>(item.editPaths);
  for (const content of item.content ?? []) {
    if (content?.type === "diff" && typeof content.path === "string" && content.path) paths.add(content.path);
  }
  const input = item.rawInput;
  const args = input && typeof input === "object" ? input as Record<string, unknown> : {};
  if (item.toolKind === "read" || item.toolKind === "search") return [...paths];
  if (["edit", "delete", "move", "write", "create"].includes(item.toolKind)) {
    for (const location of toolLocations(item.locations)) paths.add(location.path);
    for (const key of ["path", "file_path", "filePath", "oldPath", "newPath", "destination"]) {
      const value = args[key];
      if (typeof value === "string" && value) paths.add(value);
    }
  }
  const patch = typeof input === "string" ? input : args.patch ?? args.input ?? args.code;
  if (typeof patch === "string") collectPatchPaths(patch, paths);
  // Dynamically assembled patches may expose their targets only on success.
  if (item.title?.includes("apply_patch") || (typeof patch === "string" && patch.includes("tools.apply_patch("))) {
    const outputs = [item.rawOutput, ...item.content.map(entry => entry.content?.text)];
    for (const output of outputs) {
      if (typeof output !== "string") continue;
      const lines = output.trim().split(/\r?\n/);
      if (lines[0] !== "Success. Updated the following files:") continue;
      for (const line of lines.slice(1)) {
        if (!/^[AMD] .+/.test(line)) break;
        paths.add(line.slice(2));
      }
    }
  }
  // Codex can report a map of affected files instead of a textual patch.
  if (args.changes && typeof args.changes === "object" && !Array.isArray(args.changes)) {
    for (const [path, change] of Object.entries(args.changes)) {
      if (!change || typeof change !== "object" || !("type" in change)) continue;
      if (change.type !== "add" && change.type !== "update" && change.type !== "delete") continue;
      paths.add(path);
      if ("move_path" in change && typeof change.move_path === "string") paths.add(change.move_path);
    }
  }
  return [...paths];
}

/** Some providers send paths only on the initial call, then replace content with a status message. */
export function mergeToolEdits(previous: ToolItem | null, next: ToolItem) {
  if (!previous) return;
  if (previous.rawInput !== next.rawInput || previous.toolKind !== next.toolKind) {
    const earlier = editedPaths(previous);
    if (earlier.length) next.editPaths = earlier;
  } else if (previous.editPaths) {
    next.editPaths = previous.editPaths;
  }
  // A completion can repeat a path with only one side of the original diff.
  const earlierDiffs = previous.content.filter(entry => entry?.type === "diff" && typeof entry.path === "string" && entry.path);
  if (earlierDiffs.length) {
    const replaced = new Set<string>();
    const merged = next.content.map(entry => {
      if (entry?.type !== "diff" || !entry.path) return entry;
      const prior = earlierDiffs.find(diff => diff.path === entry.path);
      if (!prior) return entry;
      replaced.add(entry.path);
      return {
        ...entry,
        oldText: entry.oldText === undefined ? prior.oldText : entry.oldText,
        newText: entry.newText === undefined ? prior.newText : entry.newText,
      };
    });
    next.content = [...earlierDiffs.filter(diff => !replaced.has(diff.path!)), ...merged];
  }
  const nextLocations = toolLocations(next.locations);
  const locationPaths = new Set(nextLocations.map((location) => location.path));
  const missing = toolLocations(previous.locations).filter((location) => !locationPaths.has(location.path));
  next.locations = missing.length ? [...missing, ...nextLocations] : nextLocations;
}
