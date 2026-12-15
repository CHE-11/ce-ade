import { Film, MessageCircle, MousePointerClick, X } from "lucide-react";
import type { AgentContext } from "../../lib/agent-context";
import type { AgentMedia } from "../../lib/agent-media";
import { fileName } from "../../lib/paths";
import { domId } from "../../lib/tree";
import { FileIcon } from "../Editor/FileIcon";

export function AgentComposerAttachments({ sid, context, media, onRemoveContext, onRemoveMedia }: {
  sid: (id: string) => string;
  context: AgentContext[];
  media: AgentMedia[];
  onRemoveContext: (id: string) => void;
  onRemoveMedia: (id: string) => void;
}) {
  if (context.length === 0 && media.length === 0) return null;
  return (
    <div id={sid("agent-context")} className="flex flex-wrap gap-1 px-2 pt-2">
      {context.map((item) => (
        <span id={domId("agent-context-chip", item.id)} key={item.id} className="flex max-w-full items-center gap-1 rounded bg-zinc-800 py-0.5 pr-0.5 pl-1.5 text-[11px] text-zinc-300">
          {item.chat ? (
            <MessageCircle id={domId("agent-context-icon", item.id)} size={11} className="shrink-0 text-sky-300" />
          ) : item.page ? (
            <MousePointerClick id={domId("agent-context-icon", item.id)} size={11} className="shrink-0 text-sky-300" />
          ) : (
            <FileIcon id={domId("agent-context-icon", item.id)} path={item.path} folder={item.folder} size={11} />
          )}
          <span
            id={domId("agent-context-label", item.id)}
            className="truncate font-mono"
            title={item.chat ? [item.chat.agent, item.chat.session, item.chat.project].filter(Boolean).join(" · ") : item.page ? (item.page.selector === "body" ? [item.page.title, item.page.url].filter(Boolean).join("\n") : `${item.page.name}\n${item.page.selector}\n${item.page.url}`) : item.folder ? `${item.path}/` : item.path}
          >
            {item.chat ? item.chat.title.trim() || item.chat.session : item.page ? item.page.name : fileName(item.path)}
            {item.folder ? "/" : ""}
            {item.startLine ? `:${item.startLine}${item.endLine && item.endLine !== item.startLine ? `-${item.endLine}` : ""}` : ""}
          </span>
          {item.diagnostics?.length ? (
            <span
              id={domId("agent-context-diagnostics", item.id)}
              className="shrink-0 rounded bg-red-500/15 px-1.5 py-px text-[10px] font-medium text-red-300"
              title={item.diagnostics.join("\n")}
            >
              {item.diagnostics.length} {item.diagnostics.length === 1 ? "diagnostic" : "diagnostics"}
            </span>
          ) : null}
          <button
            id={domId("agent-context-remove", item.id)}
            type="button"
            aria-label={`Remove ${item.chat ? item.chat.title.trim() || item.chat.session : item.page ? item.page.name : item.path}`}
            onClick={() => onRemoveContext(item.id)}
            className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-100"
          >
            <X id={domId("agent-context-remove-icon", item.id)} size={10} />
          </button>
        </span>
      ))}
      {media.map((item) => (
        <span id={domId(sid("agent-media"), item.id)} key={item.id} className="flex max-w-full items-center gap-1 rounded bg-zinc-800 py-0.5 pr-0.5 pl-1.5 text-[11px] text-zinc-300">
          {item.previewUrl ? (
            <img id={domId(sid("agent-media-preview"), item.id)} src={item.previewUrl} alt="" className="size-4 rounded-sm object-cover" />
          ) : item.kind === "video" ? (
            <Film id={domId(sid("agent-media-icon"), item.id)} size={11} className="shrink-0 text-sky-300" />
          ) : (
            <FileIcon id={domId(sid("agent-media-icon"), item.id)} path={item.name} size={11} />
          )}
          <span id={domId(sid("agent-media-label"), item.id)} className="truncate font-mono" title={item.path}>
            {item.name}
          </span>
          <button
            id={domId(sid("agent-media-remove"), item.id)}
            type="button"
            aria-label={`Remove ${item.name}`}
            onClick={() => onRemoveMedia(item.id)}
            className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-100"
          >
            <X id={domId(sid("agent-media-remove-icon"), item.id)} size={10} />
          </button>
        </span>
      ))}
    </div>
  );
}
