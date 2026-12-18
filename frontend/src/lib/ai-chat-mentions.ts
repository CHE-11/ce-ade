import type { AiChatAttachment } from "../../../types/git";
import { formatChatTranscript, mentionSpans, parseChatMention } from "./agent-mentions";
import { pluginContext } from "./git-client";
import { slashEffects } from "./agent-slash";
import { isAbsolutePath } from "./paths";
import { sessionKey, useAgents } from "./stores/agents";
import { chatLibrary, invokedSkillsPrompt, skillsCatalog } from "./stores/skills";
import { fencedCodeRanges } from "./markdown-fences";

export const SKILL_ATTACHMENT_PATH = "skill:attached";

function sameAttachment(left: AiChatAttachment, right: AiChatAttachment) {
  return left.path === right.path && left.selection === right.selection && Boolean(left.folder) === Boolean(right.folder);
}

/** True when this saved attachment is already shown as an inline mention. */
export function attachmentShownInline(text: string, item: AiChatAttachment) {
  if (item.path === SKILL_ATTACHMENT_PATH) return true;
  const tokens = mentionSpans(text).map((span) => span.token);
  if (tokens.includes(JSON.stringify(item.path)) || tokens.includes(item.path) || tokens.includes(`${item.path}/`)) return true;
  const folder = item.path.replace(/[\\/]+$/, "");
  return item.folder && tokens.includes(`${folder}/`);
}

/** Resolve only explicit skill commands. A plugin or path prefix is not a local skill. */
function skillCommands(text: string) {
  const code = fencedCodeRanges(text);
  const local: string[] = [];
  const plugins: string[] = [];
  for (const match of text.matchAll(/\S+/g)) {
    const token = match[0];
    if (!/^(?:\/|@skills?:)/i.test(token) || code.some(range => match.index >= range.start && match.index < range.end)) continue;
    if (/^(?:\/|@skill:)[^/:]+\/[^/:]+:.+$/i.test(token)) plugins.push(token);
    else if (/^(?:\/|@skills?:)[a-z0-9-]+[.,!?;]?$/i.test(token)) local.push(token);
  }
  return { local, plugins };
}

/** File, chat, and skill references named in the current draft. */
export async function attachmentsForChatSend(text: string, project: string, existing: AiChatAttachment[], chatMode = false) {
  const next = existing.filter((item) => item.path !== SKILL_ATTACHMENT_PATH);
  const add = (item: AiChatAttachment) => {
    if (next.some((current) => sameAttachment(current, item))) return;
    next.push(item);
  };

  for (const span of mentionSpans(text)) {
    const token = chatMode && span.token.startsWith('"') ? span.token.slice(1, -1) : span.token;
    if (/^skills?:/i.test(token)) continue;
    const chat = parseChatMention(token);
    if (chatMode && (chat || isAbsolutePath(token) || token.includes("/") || token.includes("\\"))) continue;
    if (chat) {
      const agents = useAgents.getState();
      if (agents.project === project) await agents.prepareSession(chat.agent, chat.session);
      const current = useAgents.getState();
      const items = current.project === project ? current.states[sessionKey(chat.agent, chat.session)]?.items ?? [] : [];
      add({ path: token, folder: false, selection: formatChatTranscript(items) || `${chat.agent} · ${chat.session}` });
      continue;
    }
    const folder = token.endsWith("/");
    const path = (folder ? token.slice(0, -1) : token).trim();
    if (!path || path.endsWith(":")) continue;
    add({
      path,
      folder,
      selection: null,
      ...(isAbsolutePath(path) ? { absolute: true } : {}),
    });
  }

  const { local, plugins } = skillCommands(text);
  const invoked = local.length ? slashEffects(local.join(" "), chatMode ? await chatLibrary() : skillsCatalog()).skills : [];
  const skillText = [
    !chatMode && plugins.length ? await pluginContext(project, "aichat", plugins.join(" ")) : "",
    invoked.length > 0 ? await invokedSkillsPrompt(chatMode ? null : project || null, invoked) : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  if (skillText) add({ path: SKILL_ATTACHMENT_PATH, folder: false, selection: skillText });
  return next;
}
