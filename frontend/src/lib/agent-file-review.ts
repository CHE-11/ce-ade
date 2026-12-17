import type { HeadFile, TextFile } from "../../../types/workbench";

export type FileReview = {
  oldText: string | null;
  newText: string | null;
  source: "agent" | "disk" | "head" | "untracked";
};

export function sameFileText(left: string | null, right: string | null) {
  return left === right || (left != null && right != null && left.replaceAll("\r\n", "\n") === right.replaceAll("\r\n", "\n"));
}

export function reviewableText(file: TextFile | HeadFile) {
  if (file.binary) throw new Error("Binary file. Open Review to inspect this change.");
  if ("tooLarge" in file ? file.tooLarge : file.truncated) {
    throw new Error("File too large for a complete comparison. Open Review to inspect this change.");
  }
  return file.text;
}

/** Only an explicit null before-image means the agent created a file. */
export async function resolveFileReview(
  oldText: string | null | undefined,
  newText: string | undefined,
  readDisk: () => Promise<string | null>,
  readHead: () => Promise<HeadFile>,
): Promise<FileReview> {
  if (oldText !== undefined && newText != null) {
    return { oldText, newText, source: "agent" };
  }
  const current = await readDisk();
  if (oldText != null) return { oldText, newText: current, source: "disk" };
  const head = await readHead();
  if (head.missing) {
    if (current === null) throw new Error("File unavailable on disk and in Git HEAD.");
    return { oldText: null, newText: current, source: "untracked" };
  }
  const original = reviewableText(head);
  if (original.includes("\uFFFD")) throw new Error("Git text encoding is uncertain. Open Review to inspect this change.");
  return { oldText: original, newText: current, source: "head" };
}
