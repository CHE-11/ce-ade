import { Library, X } from "lucide-react";
import { composerParts, mentionTokenLabel } from "../../lib/agent-mentions";
import { cn } from "../../lib/cn";
import { domId } from "../../lib/tree";
import { FileIcon } from "../Editor/FileIcon";

export const MENTION_CHIP_CLASS =
  "mx-0.5 inline-flex max-w-full items-center gap-1 rounded bg-zinc-800 px-1 py-0.5 align-middle text-[12px] leading-none whitespace-nowrap text-zinc-100 select-none";

export function MentionChipFace({ id, token }: { id: string; token: string }) {
  const view = mentionTokenLabel(token);
  return (
    <>
      {view.skill ? (
        <Library id={`${id}-icon`} size={12} className="shrink-0 text-violet-300" />
      ) : (
        <FileIcon id={`${id}-icon`} path={view.path} folder={view.folder} size={12} />
      )}
      <span id={`${id}-label`} className="max-w-[12rem] truncate">
        {view.label}
      </span>
      <X id={`${id}-hide`} size={11} className="shrink-0 text-zinc-500" />
    </>
  );
}

/** Read-only file chip. The composer uses a contenteditable host around `MentionChipFace` so a click can remove it. */
export function MentionChip({ id, token }: { id: string; token: string }) {
  const view = mentionTokenLabel(token);
  return (
    <span id={id} title={view.title} className={MENTION_CHIP_CLASS}>
      {view.skill ? (
        <Library id={`${id}-icon`} size={12} className="shrink-0 text-violet-300" />
      ) : (
        <FileIcon id={`${id}-icon`} path={view.path} folder={view.folder} size={12} />
      )}
      <span id={`${id}-label`} className="max-w-[12rem] truncate">
        {view.label}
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
