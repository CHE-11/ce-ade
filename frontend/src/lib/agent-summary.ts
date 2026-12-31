import type { AgentAttachment } from "../../../types/agents";

/** Only the latest phase of the latest turn in each chat can publish a title. */
export function createTitleRequests() {
  const pending = new Map<string, Promise<string>>();
  return {
    cancel(id: string) {
      pending.delete(id);
    },
    async run(id: string, request: Promise<string>, save: (title: string) => void) {
      pending.set(id, request);
      try {
        const title = await request;
        if (pending.get(id) === request) save(title);
      } finally {
        if (pending.get(id) === request) pending.delete(id);
      }
    },
  };
}

/** Fits one truncated row in the projects tree. */
const LIMIT = 48;

/**
 * One short line for the latest request. The first sentence is kept, then clipped.
 * An attachment-only request is named from the files.
 */
export function requestSummary(text: string, media: Pick<AgentAttachment, "kind">[] = []): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.startsWith("<!-- ce-ade-")) return "";
  if (flat) return clip(flat);
  if (media.length === 0) return "";
  if (media.every((item) => item.kind === "image")) return media.length === 1 ? "Image" : `${media.length} images`;
  if (media.every((item) => item.kind === "video")) return media.length === 1 ? "Video" : `${media.length} videos`;
  return media.length === 1 ? "Attachment" : `${media.length} attachments`;
}

function clip(text: string) {
  const sentence = (text.split(/(?<=[.!?])\s/)[0] ?? text).split(" ").slice(0, 5).join(" ");
  if (sentence.length <= LIMIT) return sentence.replace(/\.+$/, "") || sentence;
  return `${sentence.slice(0, LIMIT - 1).trimEnd()}…`;
}

const generatedChatName = /^(?:chat-)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const NEW_AGENT_CONVERSATION = "New Agent Conversation";

/** A saved title stays fixed as the latest request changes. */
export function chatLabel(session: { title?: string | null; requestSummary?: string | null; name?: string | null }) {
  const title = session.title?.trim() ?? "";
  const summary = session.requestSummary?.trim() ?? "";
  if (title) return title;
  if (summary && !summary.startsWith("<!-- ce-ade-")) return summary;
  const name = session.name?.trim() || "Chat";
  return generatedChatName.test(name) ? NEW_AGENT_CONVERSATION : name;
}
