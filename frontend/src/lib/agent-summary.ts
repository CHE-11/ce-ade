import type { AgentAttachment } from "../../../types/agents";

/** Fits one truncated row in the projects tree. */
const LIMIT = 48;

/**
 * One short line for the latest request. The first sentence is kept, then clipped.
 * An attachment-only request is named from the files.
 */
export function requestSummary(text: string, media: Pick<AgentAttachment, "kind">[] = []): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat) return clip(flat);
  if (media.length === 0) return "";
  if (media.every((item) => item.kind === "image")) return media.length === 1 ? "Image" : `${media.length} images`;
  if (media.every((item) => item.kind === "video")) return media.length === 1 ? "Video" : `${media.length} videos`;
  return media.length === 1 ? "Attachment" : `${media.length} attachments`;
}

function clip(text: string) {
  const sentence = text.split(/(?<=[.!?])\s/)[0] ?? text;
  if (sentence.length <= LIMIT) return sentence.replace(/\.+$/, "") || sentence;
  return `${sentence.slice(0, LIMIT - 1).trimEnd()}…`;
}

/** Name shown for a chat. The latest request summary leads, so a narrow row keeps it visible. */
export function chatLabel(session: { title?: string | null; requestSummary?: string | null; name?: string | null }) {
  const title = session.title?.trim() ?? "";
  const summary = session.requestSummary?.trim() ?? "";
  if (summary && title && summary !== title) return `${summary} · ${title}`;
  return summary || title || session.name?.trim() || "Chat";
}
