import { ExternalLink, Film, Loader2, MessageCircle, MousePointerClick, X } from "lucide-react";
import type { AgentContext } from "../../lib/agent-context";
import { fileName, isAbsolutePath, projectKey } from "../../lib/paths";
import { workspaceProjects } from "../../lib/stores/projects";
import { domId } from "../../lib/tree";
import { FileIcon } from "../Editor/FileIcon";
import { AttachmentPreviewButton, type PreviewMedia } from "./AttachmentPreviewButton";

type MediaChip = PreviewMedia & { id: string; uploading?: boolean; error?: string };

export function AgentComposerAttachments({ sid, project, context = [], media, compact, onRemoveContext, onRemoveMedia }: {
  sid: (id: string) => string;
  project: string | null;
  context?: AgentContext[];
  media: MediaChip[];
  compact?: boolean;
  onRemoveContext?: (id: string) => void;
  onRemoveMedia: (id: string) => void;
}) {
  if (context.length === 0 && media.length === 0) return null;
  const roots = project ? (workspaceProjects(project)?.map((p) => projectKey(p.path)) ?? [projectKey(project)]) : [];
  function externalIcon(id: string, path: string) {
    if (!project || !isAbsolutePath(path)) return null;
    const key = projectKey(path);
    if (roots.some((root) => key === root || key.startsWith(`${root}/`))) return null;
    return <ExternalLink id={id} aria-label="Outside project" size="0.92em" className="shrink-0 text-amber-400" />;
  }

  return (
    <div id={sid("agent-context")} className={compact
      ? "flex min-w-0 basis-full flex-wrap gap-1 py-0.5 pl-5 [--chat-text-size:11px]"
      : "flex flex-wrap gap-1 px-2 pt-2"}>
      {context.map((item) => (
        <span id={domId(sid("agent-context-chip"), item.id)} key={item.id} data-attachment-id={item.id} title={item.chat || item.page ? undefined : item.path} className="flex max-w-full items-center gap-1 rounded bg-zinc-800 py-0.5 pr-0.5 pl-1.5 text-[length:var(--chat-text-size)] text-zinc-300">
          {item.chat ? (
            <MessageCircle id={domId("agent-context-icon", item.id)} size="0.92em" className="shrink-0 text-sky-300" />
          ) : item.page ? (
            <MousePointerClick id={domId("agent-context-icon", item.id)} size="0.92em" className="shrink-0 text-sky-300" />
          ) : (
            <FileIcon id={domId("agent-context-icon", item.id)} path={item.path} folder={item.folder} size="0.92em" />
          )}
          {!item.chat && !item.page && externalIcon(domId(sid("agent-context-external"), item.id), item.path)}
          <span
            id={domId("agent-context-label", item.id)}
            className="truncate font-mono"
            title={item.chat ? [item.chat.agent, item.chat.session, item.chat.project].filter(Boolean).join(" · ") : item.page ? (item.page.selector === "body" ? [item.page.title, item.page.url].filter(Boolean).join("\n") : `${item.page.name}\n${item.page.selector}\n${item.page.url}`) : undefined}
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
          {!item.folder && !item.chat && !item.page && (
            <AttachmentPreviewButton
              id={domId(sid("agent-context-view"), item.id)}
              project={project}
              item={item}
            />
          )}
          {onRemoveContext && (
            <button
              id={domId("agent-context-remove", item.id)}
              type="button"
              aria-label={`Remove ${item.chat ? item.chat.title.trim() || item.chat.session : item.page ? item.page.name : item.path}`}
              onClick={() => onRemoveContext(item.id)}
              className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-100"
            >
              <X id={domId("agent-context-remove-icon", item.id)} size="0.83em" />
            </button>
          )}
        </span>
      ))}
      {media.map((item) => (
        <span id={domId(sid("agent-media"), item.id)} key={item.id} data-attachment-id={item.id} title={item.error ?? item.path ?? item.name} className="flex max-w-full items-center gap-1 rounded bg-zinc-800 py-0.5 pr-0.5 pl-1.5 text-[length:var(--chat-text-size)] text-zinc-300">
          {item.previewUrl ? (
            <img id={domId(sid("agent-media-preview"), item.id)} src={item.previewUrl} alt="" className="size-4 shrink-0 rounded-sm object-cover" />
          ) : item.kind === "video" ? (
            <Film id={domId(sid("agent-media-icon"), item.id)} size="0.92em" className="shrink-0 text-sky-300" />
          ) : (
            <FileIcon id={domId(sid("agent-media-icon"), item.id)} path={item.name} size="0.92em" />
          )}
          {item.path && externalIcon(domId(sid("agent-media-external"), item.id), item.path)}
          <span id={domId(sid("agent-media-label"), item.id)} className="min-w-0 truncate font-mono">
            {item.name}
          </span>
          {item.error ? (
            <span id={domId(sid("agent-media-error"), item.id)} role="status" aria-label={`${item.name}: ${item.error}`}
              className="shrink-0 text-[11px] text-red-300">Upload failed</span>
          ) : item.uploading ? (
            <Loader2 id={domId(sid("agent-media-uploading"), item.id)} size={12} role="img" aria-label={`Uploading ${item.name}`}
              className="shrink-0 text-zinc-400 motion-safe:animate-spin" />
          ) : null}
          <AttachmentPreviewButton id={domId(sid("agent-media-view"), item.id)} project={project} item={item} />
          <button
            id={domId(sid("agent-media-remove"), item.id)}
            type="button"
            aria-label={`Remove ${item.name}`}
            onClick={() => onRemoveMedia(item.id)}
            className="shrink-0 rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500"
          >
            <X id={domId(sid("agent-media-remove-icon"), item.id)} size="0.83em" />
          </button>
        </span>
      ))}
    </div>
  );
}
