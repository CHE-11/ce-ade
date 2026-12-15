import type { AiChatAttachment } from "../../../types/git";
import { formatChatTranscript, mentionSpans, parseChatMention } from "./agent-mentions";
import { pluginContext } from "./git-client";
import { slashEffects } from "./agent-slash";
import { isAbsolutePath } from "./paths";
import { sessionKey, useAgents } from "./stores/agents";
import { invokedSkillsPrompt, skillsCatalog, skillsForPrompt } from "./stores/skills";

export const SKILL_ATTACHMENT_PATH = "skill:attached";

function sameAttachment(left: AiChatAttachment, right: AiChatAttachment) {
  return left.path === right.path && left.selection === right.selection && Boolean(left.folder) === Boolean(right.folder);
}

/** True when this saved attachment is already shown as an inline mention. */
export function attachmentShownInline(text: string, item: AiChatAttachment) {
  if (item.path === SKILL_ATTACHMENT_PATH) return true;
  const tokens = mentionSpans(text).map((span) => span.token);
  if (tokens.includes(item.path) || tokens.includes(`${item.path}/`)) return true;
  const folder = item.path.replace(/[\\/]+$/, "");
  return item.folder && tokens.includes(`${folder}/`);
}

/** File, chat, and skill references named in the draft, plus skills sent with each message. */
export async function attachmentsForChatSend(text: string, project: string, existing: AiChatAttachment[]) {
  const next = existing.filter((item) => item.path !== SKILL_ATTACHMENT_PATH);
  const add = (item: AiChatAttachment) => {
    if (next.some((current) => sameAttachment(current, item))) return;
    next.push(item);
  };

  for (const span of mentionSpans(text)) {
    const token = span.token;
    if (/^skill:/i.test(token)) continue;
    const chat = parseChatMention(token);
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

  const catalog = skillsCatalog();
  const invoked = slashEffects(text, catalog).skills;
  const invokedIds = new Set(invoked.map((skill) => skill.id));
  const standing = skillsForPrompt().filter((skill) => !invokedIds.has(skill.id));
  const skillText = [
    await pluginContext(project, "aichat", text),
    standing.length > 0 ? await invokedSkillsPrompt(project || null, standing) : "",
    invoked.length > 0 ? await invokedSkillsPrompt(project || null, invoked) : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  if (skillText) add({ path: SKILL_ATTACHMENT_PATH, folder: false, selection: skillText });
  return next;
}
