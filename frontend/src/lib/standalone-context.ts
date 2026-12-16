export function proposedText(reply: string, snapshot: string, current: string) {
  if (snapshot !== current || snapshot.length > 80000) return null;
  const blocks = [...reply.matchAll(/^\x60{3}[^\n\x60]*\n([\s\S]*?)^\x60{3}[ \t]*\r?$/gm)];
  if (blocks.length !== 1) return null;
  const text = blocks[0][1].replace(/\r?\n$/, snapshot.endsWith("\n") ? "\n" : "");
  return text && text !== snapshot ? text : null;
}

export function ownsTurn(active: string | null, incoming: string) {
  return Boolean(active) && active === incoming;
}

export function fileHistory(value: unknown) {
  const data = value as { active?: unknown; recent?: unknown } | null;
  const recent: string[] = Array.isArray(data?.recent)
    ? [...new Set(data.recent.filter(p => typeof p === "string" && p))] : [];
  return { recent, active: typeof data?.active === "string" && recent.includes(data.active) ? data.active : "" };
}

export function fileAttachment(path: string, selection: string | null, extras: {path: string; folder: boolean}[]) {
  if (extras.some(item => item.folder || item.path !== path)) throw Error("Only the open file can be sent in this chat. Remove other attachments first.");
  return [{ path, folder: false, absolute: true, selection }];
}
