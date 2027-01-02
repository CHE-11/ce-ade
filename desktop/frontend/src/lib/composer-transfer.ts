import type { AgentAttachment } from "../../../types/agents";
import { formatAgentContext, pathMentionToken, resolveAttachedPath, type AgentContext } from "./agent-context";
import type { AgentMedia } from "./agent-media";

type TransferMedia = AgentAttachment & Partial<Pick<AgentMedia, "id" | "mentionToken" | "previewFile">>;
export type ComposerTransfer = { text: string; context: AgentContext[]; media: TransferMedia[] };

export function hasInput(draft: ComposerTransfer) {
  return Boolean(draft.text || draft.context.length || draft.media.length);
}

export function sameContext(item: AgentContext, other: Omit<AgentContext, "id">) {
  return item.path === other.path && item.chat?.project === other.chat?.project &&
    item.chat?.recordId === other.chat?.recordId && item.chat?.session === other.chat?.session &&
    item.chat?.agent === other.chat?.agent && item.page?.selector === other.page?.selector &&
    Boolean(item.folder) === Boolean(other.folder) && item.startLine === other.startLine &&
    item.endLine === other.endLine && item.text === other.text &&
    (item.diagnostics ?? []).join("\n") === (other.diagnostics ?? []).join("\n");
}

export function appendAttachments(
  existing: { context: AgentContext[]; media: AgentMedia[] },
  draft: ComposerTransfer,
  newId: (prefix: string) => string,
  pathKey: (path: string) => string,
) {
  const context = existing.context.slice();
  const media = existing.media.slice();
  for (const item of draft.context) {
    if (!context.some(other => sameContext(other, item))) context.push({ ...item, id: newId("ctx") });
  }
  for (const item of draft.media) {
    if (media.some(other => pathKey(other.path) === pathKey(item.path))) continue;
    const previewUrl = item.previewFile ? URL.createObjectURL(item.previewFile) : null;
    media.push({ ...item, id: newId("media"), previewUrl });
  }
  return { context, media };
}

/** A media mention may have both a file context and an image attachment. */
export function attachmentAt(
  draft: ComposerTransfer,
  { attachmentId, attachmentMedia, mentionToken }: DOMStringMap,
  tokenOf: (item: AgentContext) => string | null,
): ComposerTransfer | null {
  if (!mentionToken && !attachmentId && attachmentMedia == null) return null;
  const context = draft.context.filter(item => mentionToken ? tokenOf(item) === mentionToken : item.id === attachmentId);
  const media = draft.media.filter((item, index) => {
    if (mentionToken) return item.mentionToken === mentionToken;
    return attachmentMedia != null ? String(index) === attachmentMedia : item.id === attachmentId;
  });
  // A space after an inline reference lets the editor finish the chip instead
  // of reopening its @ suggestion list at the end of the pasted token.
  const result = { text: mentionToken ? "@" + mentionToken + " " : "", context, media };
  return hasInput(result) ? result : null;
}

export function readableDraft(draft: ComposerTransfer) {
  const parts = [draft.text];
  for (const item of draft.context) {
    if (!item.chat && !item.page && item.text == null && !item.startLine) {
      const token = "@" + pathMentionToken(item.path, item.folder);
      const at = draft.text.indexOf(token);
      if (at >= 0 && (at === 0 || /\s/.test(draft.text[at - 1])) &&
          (at + token.length === draft.text.length || /\s/.test(draft.text[at + token.length]))) continue;
    }
    parts.push(item.pasted && item.text != null ? item.text : formatAgentContext(item));
  }
  for (const item of draft.media) parts.push(item.path);
  return parts.filter(Boolean).join("\n\n");
}

/** A relative file or chat must never silently point at a different project. */
export function inProject(draft: ComposerTransfer, source: string, destination: string): ComposerTransfer {
  if (source === destination) return draft;
  const context = draft.context.map(item => {
    if (item.page || item.pasted) return item;
    if (item.chat) return { ...item, chat: { ...item.chat, project: item.chat.project || source } };
    const { contextPath } = resolveAttachedPath(destination, false, source, item.path);
    return { ...item, path: contextPath };
  });
  return { ...draft, context };
}

// The system clipboard gets readable text and an opaque marker. Only the
// originating window can turn that marker back into trusted file references.
// Never deserialize paths, preview URLs or chat identities from external HTML.
type Copy = { marker: string; plain: string; project: string; draft: ComposerTransfer };
let copied: Copy | undefined;

export function restoreCopy(copy: Copy | undefined, plain: string, html: string, project: string) {
  if (!copy || !html.includes('id="' + copy.marker + '"') ||
      plain.replace(/\r\n/g, "\n") !== copy.plain.replace(/\r\n/g, "\n")) return null;
  return inProject(copy.draft, copy.project, project);
}

export function pastedDraft(data: DataTransfer, project: string) {
  if (!copied) return null;
  const plain = data.getData("text/plain");
  // Avoid materializing a potentially huge HTML version of an unrelated paste.
  if (plain.length > copied.plain.length * 2 || copied.plain.length > plain.length * 2) return null;
  return restoreCopy(copied, plain, data.getData("text/html"), project);
}

export async function copyDraft(project: string, draft: ComposerTransfer) {
  const plain = readableDraft(draft);
  if (!plain) return;
  if (!draft.context.length && !draft.media.length) {
    await navigator.clipboard.writeText(plain);
    copied = undefined;
    return;
  }
  const marker = "ce-ade-draft-" + crypto.randomUUID();
  const block = document.createElement("pre");
  block.id = marker;
  block.textContent = plain;
  const html = block.outerHTML;
  try {
    await navigator.clipboard.write([new ClipboardItem({
      "text/plain": new Blob([plain], { type: "text/plain" }),
      "text/html": new Blob([html], { type: "text/html" }),
    })]);
  } catch (error) {
    // Some native webviews only expose formatted clipboard writes in a copy event.
    let handled = false;
    const write = (event: ClipboardEvent) => {
      if (!event.clipboardData) return;
      event.preventDefault();
      event.clipboardData.setData("text/plain", plain);
      event.clipboardData.setData("text/html", html);
      handled = true;
    };
    document.addEventListener("copy", write, true);
    try {
      if (!document.execCommand("copy") || !handled) throw error;
    } finally {
      document.removeEventListener("copy", write, true);
    }
  }
  copied = { marker, plain, project, draft };
}

/** WebView2 may decline execCommand("paste") for a menu action. */
export async function readDraftClipboard(project: string) {
  if (copied && navigator.clipboard.read) {
    try {
      for (const item of await navigator.clipboard.read()) {
        if (!item.types.includes("text/plain")) continue;
        const plain = await (await item.getType("text/plain")).text();
        const html = item.types.includes("text/html") ? await (await item.getType("text/html")).text() : "";
        return restoreCopy(copied, plain, html, project) ?? plain;
      }
    } catch {
      // Some webviews allow text access only.
    }
  }
  return navigator.clipboard.readText();
}
