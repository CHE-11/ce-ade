import type { AiChatAttachment } from "../../../types/git";
import { mentionSpans } from "./agent-mentions";
import { attachmentAt, type ComposerTransfer } from "./composer-transfer";
import { isAbsolutePath } from "./paths";

export function aiChatDraft(text: string, attachments: AiChatAttachment[]): ComposerTransfer {
  const context = attachments.map((item, index) => ({
    id: String(index), path: item.path, folder: item.folder,
    text: item.selection, language: "", startLine: null, endLine: null,
  })).filter(item => item.path !== "skill:attached");
  // AI Chat normally resolves inline files only at send time. Record their
  // source now so a paste in a different project cannot change their meaning.
  for (const { token } of mentionSpans(text)) {
    if (/^(skill|chat):/i.test(token) || token.startsWith('"')) continue;
    const folder = token.endsWith("/");
    const path = folder ? token.slice(0, -1) : token;
    const id = "inline:" + token;
    if (!path || context.some(item => item.id === id)) continue;
    context.push({ id, path, folder, text: null, language: "", startLine: null, endLine: null });
  }
  return { text, context, media: [] };
}

export function aiChatChip(attachments: AiChatAttachment[], data: DOMStringMap) {
  // An inline reference should never include a separate selection from the same file.
  const draft = data.mentionToken ? aiChatDraft("@" + data.mentionToken + " ", []) : aiChatDraft("", attachments);
  return attachmentAt(draft, data, item => item.path + (item.folder ? "/" : ""));
}

export function aiChatPaste(draft: ComposerTransfer) {
  const attachments: AiChatAttachment[] = [];
  let text = draft.text;
  const add = (path: string, folder: boolean, selection: string | null) => {
    attachments.push({ path, folder, selection, ...(isAbsolutePath(path) ? { absolute: true } : {}) });
  };
  for (const item of draft.context) {
    const token = item.path + (item.folder ? "/" : "");
    if (item.id.startsWith("inline:")) {
      if (item.id === "inline:" + token) continue;
      // A rebased path can contain spaces. Keep it as a separate chip.
      for (const span of mentionSpans(text).reverse()) {
        if (span.token === item.id.slice(7)) text = text.slice(0, span.start) + text.slice(span.end);
      }
    }
    add(item.path, !!item.folder, item.text);
  }
  for (const item of draft.media) add(item.path, false, null);
  return { text, attachments };
}
