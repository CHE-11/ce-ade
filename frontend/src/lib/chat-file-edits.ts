import type { ChatFileEdit, EditableChatFile } from "../../../types/git";

export function parseChatFileEdits(reply: string, files: EditableChatFile[]) {
  const fence = /^\x60\x60\x60ce-ade-edits[ \t]*\r?\n([\s\S]*?)^\x60\x60\x60[ \t]*(?:\r?\n)?$/m;
  const block = fence.exec(reply.trimEnd());
  if (!block || block.index + block[0].length !== reply.trimEnd().length) return { reply, edits: [] };
  let replacements: unknown;
  try { replacements = JSON.parse(block[1]); }
  catch { return { reply, edits: [] }; }
  if (!Array.isArray(replacements) || replacements.length > files.length) return { reply, edits: [] };

  const originals = new Map(files.map(file => [file.path, file.original]));
  const seen = new Set<string>();
  const edits: ChatFileEdit[] = [];
  for (const item of replacements) {
    if (!item || typeof item.path !== "string" || typeof item.text !== "string" ||
        item.text.length > 240_000 || item.text.includes("\0") || seen.has(item.path)) return { reply, edits: [] };
    const original = originals.get(item.path);
    if (original === undefined) return { reply, edits: [] };
    seen.add(item.path);
    if (item.text !== original) edits.push({ path: item.path, original, text: item.text });
  }
  const summary = reply.slice(0, block.index).trimEnd();
  return { reply: summary || (edits.length ? "Prepared file changes for review." : "No file changes proposed."), edits };
}
