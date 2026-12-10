import {
  Brain,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleX,
  FileDiff,
  FilePen,
  FileSearch,
  FileText,
  Globe,
  Loader2,
  MoveRight,
  SquareTerminal,
  Trash2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { memo, useMemo, useState } from "react";
import type { AcpToolContent } from "../../../../types/agents";
import { cn } from "../../lib/cn";
import { diffLines } from "../../lib/line-diff";
import { relativeTo } from "../../lib/paths";
import type { ToolItem } from "../../lib/stores/agents";
import { useEditor } from "../../lib/stores/editor";

const KIND_ICONS: Record<string, LucideIcon> = {
  read: FileText,
  edit: FilePen,
  delete: Trash2,
  move: MoveRight,
  search: FileSearch,
  execute: SquareTerminal,
  think: Brain,
  fetch: Globe,
  other: Wrench,
};

const DIFF_LINE_LIMIT = 120;

type Props = {
  item: ToolItem;
  project: string | null;
  onOpenDiff: (path: string) => void;
};

function projectPath(project: string | null, path: string) {
  if (!project) return path;
  return relativeTo(project, path) ?? path.replaceAll("\\", "/");
}

function StatusIcon({ id, status }: { id: string; status: string }) {
  if (status === "completed") return <CircleCheck id={id} size={12} className="shrink-0 text-emerald-400" />;
  if (status === "failed") return <CircleX id={id} size={12} className="shrink-0 text-red-400" />;
  if (status === "in_progress") return <Loader2 id={id} size={12} className="shrink-0 animate-spin text-sky-300" />;
  return <CircleDashed id={id} size={12} className="shrink-0 text-zinc-500" />;
}

function DiffBlock({ id, content }: { id: string; content: AcpToolContent }) {
  const rows = useMemo(() => diffLines(content.oldText ?? "", content.newText ?? "").filter((row) => row.kind !== "same"), [content.oldText, content.newText]);
  const shown = rows.slice(0, DIFF_LINE_LIMIT);
  return (
    <div id={id} className="overflow-x-auto rounded border border-zinc-800 bg-zinc-950 font-mono text-[11px] leading-[1.45]">
      {shown.map((row, index) => (
        <div id={`${id}-row-${index}`} key={index}>
          {row.remote !== null && row.kind !== "added" ? (
            <div id={`${id}-old-${index}`} className="bg-red-500/10 px-2 whitespace-pre text-red-200">
              - {row.remote}
            </div>
          ) : null}
          {row.stash !== null && row.kind !== "removed" ? (
            <div id={`${id}-new-${index}`} className="bg-emerald-500/10 px-2 whitespace-pre text-emerald-200">
              + {row.stash}
            </div>
          ) : null}
        </div>
      ))}
      {rows.length > shown.length ? (
        <div id={`${id}-more`} className="px-2 py-0.5 text-zinc-500">
          {rows.length - shown.length} more changed lines
        </div>
      ) : null}
      {rows.length === 0 ? (
        <div id={`${id}-same`} className="px-2 py-0.5 text-zinc-500">
          No line changes.
        </div>
      ) : null}
    </div>
  );
}

function outputText(content: AcpToolContent[]) {
  return content
    .map((item) => (item.type === "content" && item.content && typeof item.content.text === "string" ? item.content.text : ""))
    .filter(Boolean)
    .join("\n");
}

export const ToolCallCard = memo(function ToolCallCard({ item, project, onOpenDiff }: Props) {
  const [open, setOpen] = useState(item.status === "failed");
  const Icon = KIND_ICONS[item.toolKind] ?? Wrench;
  const diffs = item.content.filter((content) => content.type === "diff" && content.path);
  const text = outputText(item.content);
  const terminal = item.content.some((content) => content.type === "terminal");
  const id = `tool-${item.id.replace(/[^\w-]/g, "_")}`;
  const hasBody = diffs.length > 0 || text.length > 0 || terminal || item.rawInput !== undefined;

  return (
    <div id={id} className={cn("rounded-md border bg-zinc-900/60 text-xs", item.status === "failed" ? "border-red-500/30" : "border-zinc-800")}>
      <button
        id={`${id}-header`}
        type="button"
        aria-expanded={open}
        disabled={!hasBody}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full min-w-0 items-center gap-1.5 px-2 py-1.5 text-left hover:bg-zinc-800/50 disabled:hover:bg-transparent"
      >
        {hasBody ? (
          open ? (
            <ChevronDown id={`${id}-chevron`} size={12} className="shrink-0 text-zinc-500" />
          ) : (
            <ChevronRight id={`${id}-chevron`} size={12} className="shrink-0 text-zinc-500" />
          )
        ) : (
          <span id={`${id}-chevron`} className="w-3 shrink-0" />
        )}
        <Icon id={`${id}-icon`} size={13} className="shrink-0 text-zinc-400" />
        <span id={`${id}-title`} className="min-w-0 flex-1 truncate text-zinc-200" title={item.title}>
          {item.title}
        </span>
        <StatusIcon id={`${id}-status`} status={item.status} />
      </button>
      {item.locations.length > 0 ? (
        <div id={`${id}-locations`} className="flex flex-wrap gap-1 px-2 pb-1.5 pl-7">
          {item.locations.slice(0, 8).map((location, index) => {
            const path = projectPath(project, location.path);
            return (
              <button
                id={`${id}-location-${index}`}
                key={`${location.path}:${location.line ?? 0}:${index}`}
                type="button"
                onClick={() => useEditor.getState().openFile(path, { line: location.line ?? undefined, column: 1, preview: true })}
                className="max-w-full truncate rounded bg-zinc-800/80 px-1.5 py-0.5 font-mono text-[10.5px] text-sky-300 hover:bg-zinc-700"
                title={location.path}
              >
                {path}
                {location.line ? `:${location.line}` : ""}
              </button>
            );
          })}
        </div>
      ) : null}
      {open && hasBody ? (
        <div id={`${id}-body`} className="flex flex-col gap-2 border-t border-zinc-800 px-2 py-2">
          {diffs.map((content, index) => {
            const path = projectPath(project, content.path ?? "");
            return (
              <div id={`${id}-diff-${index}`} key={`${content.path}:${index}`} className="flex flex-col gap-1">
                <div id={`${id}-diff-header-${index}`} className="flex items-center gap-1.5">
                  <span id={`${id}-diff-path-${index}`} className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-300">
                    {path}
                  </span>
                  <button
                    id={`${id}-diff-open-${index}`}
                    type="button"
                    onClick={() => useEditor.getState().openFile(path)}
                    className="flex items-center gap-1 rounded px-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    <FileText id={`${id}-diff-open-icon-${index}`} size={11} />
                    Open
                  </button>
                  <button
                    id={`${id}-diff-compare-${index}`}
                    type="button"
                    onClick={() => onOpenDiff(path)}
                    className="flex items-center gap-1 rounded px-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    <FileDiff id={`${id}-diff-compare-icon-${index}`} size={11} />
                    Diff
                  </button>
                </div>
                <DiffBlock id={`${id}-diff-block-${index}`} content={content} />
              </div>
            );
          })}
          {text ? (
            <pre id={`${id}-output`} className="max-h-64 overflow-auto rounded border border-zinc-800 bg-zinc-950 px-2 py-1.5 font-mono text-[11px] whitespace-pre-wrap text-zinc-300">
              {text.length > 8000 ? `${text.slice(0, 8000)}\n…` : text}
            </pre>
          ) : null}
          {terminal && !text ? (
            <p id={`${id}-terminal`} className="text-[11px] text-zinc-500">
              The agent ran this in a terminal.
            </p>
          ) : null}
          {item.rawInput !== undefined && diffs.length === 0 ? (
            <details id={`${id}-input`} className="text-[11px] text-zinc-500">
              <summary id={`${id}-input-summary`} className="cursor-pointer select-none hover:text-zinc-300">
                Input
              </summary>
              <pre id={`${id}-input-json`} className="mt-1 max-h-48 overflow-auto rounded bg-zinc-950 px-2 py-1.5 font-mono whitespace-pre-wrap text-zinc-400">
                {JSON.stringify(item.rawInput, null, 2)}
              </pre>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});
