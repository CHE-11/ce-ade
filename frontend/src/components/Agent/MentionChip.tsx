import { Library, MessageCircle, X } from "lucide-react";
import { composerParts, mentionTokenLabel } from "../../lib/agent-mentions";
import { chatLabel } from "../../lib/agent-summary";
import { cn } from "../../lib/cn";
import { relativeTo } from "../../lib/paths";
import { useAgents } from "../../lib/stores/agents";
import { useEditor } from "../../lib/stores/editor";
import { domId } from "../../lib/tree";
import { statPath } from "../../lib/workbench-client";
import { FileIcon } from "../Editor/FileIcon";

function useChatMentionLabel(agent: string, session: string, fallback: string) {
  return useAgents((state) => {
    if (!agent || !session) return fallback;
    if (state.active.agent !== agent) return session || fallback;
    const listed = state.sessions.find((item) => item.name === session);
    return listed ? chatLabel(listed) : session || fallback;
  });
}

export async function openMentionFile(view: ReturnType<typeof mentionTokenLabel>) {
  const { project } = useEditor.getState();
  if (!project || view.chat || view.skill || view.folder || !view.path) return;
  const path = relativeTo(project, view.path) ?? view.path;
  const stat = await statPath(project, path).catch(() => null);
  const editor = useEditor.getState();
  if (stat?.exists && !stat.folder && editor.project === project) editor.openFile(path);
}

export const MENTION_CHIP_CLASS =
  "mx-0.5 inline-flex max-w-full items-center gap-1 rounded bg-zinc-800 px-1 py-0.5 align-middle leading-none whitespace-nowrap text-zinc-100 select-none";

export function MentionChipFace({ id, token }: { id: string; token: string }) {
  const view = mentionTokenLabel(token);
  const chatName = useChatMentionLabel(view.agent, view.session, view.label);
  return (
    <>
      {view.chat ? (
        <MessageCircle id={`${id}-icon`} size={12} className="shrink-0 text-sky-300" />
      ) : view.skill ? (
        <Library id={`${id}-icon`} size={12} className="shrink-0 text-violet-300" />
      ) : (
        <FileIcon id={`${id}-icon`} path={view.path} folder={view.folder} size={12} />
      )}
      <span id={`${id}-label`} className="max-w-[12rem] truncate">
        {view.chat ? chatName : view.label}
      </span>
      <X id={`${id}-hide`} data-remove-mention="" aria-label="Remove mention" size={11} className="shrink-0 text-zinc-500 hover:text-zinc-100" />
    </>
  );
}

/** Read-only file chip. The composer uses a contenteditable host around `MentionChipFace` to edit or remove it. */
export function MentionChip({ id, token }: { id: string; token: string }) {
  const view = mentionTokenLabel(token);
  const chatName = useChatMentionLabel(view.agent, view.session, view.label);
  return (
    <span
      id={id}
      data-mention-token={token}
      title={view.title}
      className={MENTION_CHIP_CLASS}
      onClick={(event) => {
        if (!(event.ctrlKey || event.metaKey) || view.chat || view.skill || view.folder) return;
        event.preventDefault();
        event.stopPropagation();
        void openMentionFile(view);
      }}
    >
      {view.chat ? (
        <MessageCircle id={`${id}-icon`} size={12} className="shrink-0 text-sky-300" />
      ) : view.skill ? (
        <Library id={`${id}-icon`} size={12} className="shrink-0 text-violet-300" />
      ) : (
        <FileIcon id={`${id}-icon`} path={view.path} folder={view.folder} size={12} />
      )}
      <span id={`${id}-label`} className="max-w-[12rem] truncate">
        {view.chat ? chatName : view.label}
      </span>
    </span>
  );
}

/** Renders composer text with `@path` tokens as file chips. */
export function MentionText({ id, text, className }: { id: string; text: string; className?: string }) {
  const parts = composerParts(text, null);
  return (
    <>
      {parts.map((part, index) => {
        if (part.kind === "text") {
          return (
            <span id={`${id}-run-${index}`} key={`${id}-run-${index}`} className={className}>
              {part.text}
            </span>
          );
        }
        const chipId = domId(`${id}-file`, `${index}:${part.token}`);
        return <MentionChip id={chipId} key={chipId} token={part.token} />;
      })}
    </>
  );
}

export function mentionChipClass(interactive: boolean) {
  return cn(MENTION_CHIP_CLASS, interactive && "cursor-pointer hover:bg-zinc-700");
}
