import {
  Brain,
  ChevronDown,
  ChevronRight,
  FileText,
  Globe,
  Image,
  MoveRight,
  Paperclip,
  Pencil,
  Search,
  Shuffle,
  Sparkles,
  SquareTerminal,
  Trash2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ChatSource, ChatSourceKind, TurnStatus } from "../../../../../types/agents";
import { cn } from "../../../lib/cn";
import { SOURCE_LABELS } from "../../../lib/chat-stats";
import { useEditor } from "../../../lib/stores/editor";

export type Sid = (id: string) => string;

export const SOURCE_ICONS: Record<ChatSourceKind, LucideIcon> = {
  context: Paperclip,
  media: Image,
  read: FileText,
  edit: Pencil,
  search: Search,
  web: Globe,
  skill: Sparkles,
};

export const SOURCE_TONES: Record<ChatSourceKind, string> = {
  context: "text-sky-300",
  media: "text-pink-300",
  read: "text-zinc-300",
  edit: "text-amber-300",
  search: "text-violet-300",
  web: "text-emerald-300",
  skill: "text-fuchsia-300",
};

const TOOL_ICONS: Record<string, LucideIcon> = {
  read: FileText,
  edit: Pencil,
  delete: Trash2,
  move: MoveRight,
  search: Search,
  execute: SquareTerminal,
  think: Brain,
  fetch: Globe,
  switch_mode: Shuffle,
};

export const TOOL_KIND_LABELS: Record<string, string> = {
  read: "Read",
  edit: "Edit",
  delete: "Delete",
  move: "Move",
  search: "Search",
  execute: "Run",
  think: "Think",
  fetch: "Fetch",
  switch_mode: "Switch mode",
  other: "Other",
};

export function ToolKindIcon({ id, kind, className }: { id: string; kind: string; className?: string }) {
  const Icon = TOOL_ICONS[kind] ?? Wrench;
  return <Icon id={id} size={12} className={cn("shrink-0 text-zinc-500", className)} />;
}

export function SourceKindIcon({ id, kind, className }: { id: string; kind: ChatSourceKind; className?: string }) {
  const Icon = SOURCE_ICONS[kind];
  return <Icon id={id} size={12} className={cn("shrink-0", SOURCE_TONES[kind], className)} />;
}

export function statusTone(status: TurnStatus | null) {
  if (status === null) return "bg-sky-400 animate-pulse";
  if (status === "done") return "bg-emerald-400";
  if (status === "cancelled") return "bg-zinc-500";
  if (status === "permissionDenied") return "bg-amber-400";
  return "bg-red-400";
}

export function StatusDot({ id, status }: { id: string; status: TurnStatus | null }) {
  return <span id={id} className={cn("inline-block size-1.5 shrink-0 rounded-full", statusTone(status))} />;
}

/** A titled block that folds away. */
export function Section({ sid, id, title, aside, defaultOpen = true, children }: { sid: Sid; id: string; title: string; aside?: ReactNode; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section id={sid(`chat-stats-${id}`)} className="border-t border-zinc-800/70">
      <button
        id={sid(`chat-stats-${id}-toggle`)}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex h-7 w-full items-center gap-1 px-2 text-left text-[11px] font-semibold tracking-wide text-zinc-400 uppercase select-none hover:bg-zinc-800/50"
      >
        {open ? (
          <ChevronDown id={sid(`chat-stats-${id}-chevron`)} size={13} className="shrink-0 text-zinc-500" />
        ) : (
          <ChevronRight id={sid(`chat-stats-${id}-chevron`)} size={13} className="shrink-0 text-zinc-500" />
        )}
        <span id={sid(`chat-stats-${id}-title`)} className="min-w-0 flex-1 truncate">
          {title}
        </span>
        {aside ? (
          <span id={sid(`chat-stats-${id}-aside`)} className="shrink-0 text-[11px] font-normal tracking-normal text-zinc-500 normal-case">
            {aside}
          </span>
        ) : null}
      </button>
      {open ? (
        <div id={sid(`chat-stats-${id}-body`)} className="px-3 pt-1 pb-3">
          {children}
        </div>
      ) : null}
    </section>
  );
}

function openSource(source: ChatSource) {
  if (source.url) {
    useEditor.getState().openBrowser(source.url);
    return;
  }
  if (source.path) useEditor.getState().openFile(source.path, { line: source.line, column: 1, preview: true });
}

export function sourceOpens(source: ChatSource) {
  return Boolean(source.url || source.path);
}

export function SourceRow({ id, source }: { id: string; source: ChatSource }) {
  const opens = sourceOpens(source);
  const title = `${SOURCE_LABELS[source.kind]}: ${source.url ?? source.label}${source.count > 1 ? ` (used ${source.count} times)` : ""}`;
  return (
    <li id={id} className="list-none">
      <button
        id={`${id}-button`}
        type="button"
        title={title}
        disabled={!opens}
        onClick={() => openSource(source)}
        className={cn(
          "flex h-6 w-full min-w-0 items-center gap-1.5 rounded px-1.5 text-left text-xs text-zinc-300",
          opens ? "cursor-pointer hover:bg-zinc-800/70 hover:text-zinc-100" : "cursor-default",
        )}
      >
        <SourceKindIcon id={`${id}-icon`} kind={source.kind} />
        <span id={`${id}-label`} className="min-w-0 flex-1 truncate font-mono text-[11px]" dir={source.path ? "rtl" : undefined}>
          {source.path ? <bdi id={`${id}-label-text`}>{source.label}</bdi> : source.label}
        </span>
        {source.count > 1 ? (
          <span id={`${id}-count`} className="shrink-0 rounded bg-zinc-800 px-1 text-[10px] text-zinc-400 tabular-nums">
            ×{source.count}
          </span>
        ) : null}
      </button>
    </li>
  );
}
