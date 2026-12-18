import type { ChatFileEdit, EditableChatFile } from "../../../types/git";

// Some text-only models introduce a replacement in prose. Accept exactly
// one complete fence with an explicit, exact target. Examples stay in chat.
function namedReplacement(reply: string, files: EditableChatFile[]) {
  if (files.length !== 1 || reply.split("```").length !== 3) return;
  const match = /^(?:Proposed replacement for (.+?)|Replace the contents of (.+?) with):[ \t]*\r?\n\s*```[\w.+-]*[ \t]*\r?\n([\s\S]+?)^```[ \t]*\r?$/im.exec(reply);
  if (!match) return;
  const path = (match[1] ?? match[2]).replace(/^`([^`]+)`$/, "$1");
  if (path !== files[0].path || !match[3].trim()) return;
  return { path, text: match[3] };
}

export function parseChatFileEdits(reply: string, files: EditableChatFile[], calls: unknown[] = []) {
  let summary = reply.trimEnd();
  let replacements: unknown = calls;
  if (!calls.length) {
    const fence = /^\x60\x60\x60ce-ade-edits[ \t]*\r?\n([\s\S]*?)^\x60\x60\x60[ \t]*(?:\r?\n)?$/m;
    const block = fence.exec(summary);
    if (block && block.index + block[0].length === summary.length) {
      try { replacements = JSON.parse(block[1]); }
      catch { return { reply, edits: [] }; }
      summary = summary.slice(0, block.index).trimEnd();
    } else {
      const replacement = namedReplacement(summary, files);
      if (!replacement) return { reply, edits: [] };
      replacements = [replacement];
    }
  }
  const invalid = () => {
    if (calls.length) throw new Error("The proposed edits did not match the attached files. No changes were made.");
    return { reply, edits: [] };
  };
  if (!Array.isArray(replacements) || replacements.length > files.length) return invalid();

  const originals = new Map(files.map(file => [file.path, file]));
  const seen = new Set<string>();
  const edits: ChatFileEdit[] = [];
  for (const item of replacements) {
    const path = calls.length && files.length === 1 && item?.path === undefined ? files[0].path : item?.path;
    if (typeof path !== "string" || typeof item?.text !== "string" ||
        new TextEncoder().encode(item.text).length > 240_000 || item.text.includes("\0") || seen.has(path)) return invalid();
    const file = originals.get(path);
    if (!file) return invalid();
    seen.add(path);
    if (item.text !== file.original) edits.push({ ...file, text: item.text });
  }
  return { reply: summary || (edits.length ? "Prepared file changes for review." : "No file changes proposed."), edits };
}
