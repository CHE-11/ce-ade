import {
  Brain,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleX,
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
import { cancelAgentFileChange } from "../../lib/agent-file-change";
import { toolLabel } from "../../lib/agent-transcript-rows";
import { cn } from "../../lib/cn";
import { relativeTo } from "../../lib/paths";
import { useAgents, type ToolItem } from "../../lib/stores/agents";
import { useEditor } from "../../lib/stores/editor";
import { FileChangeCard } from "./FileChangeCard";
import { TaskProgressCard } from "./TaskProgressCard";
import { taskProgressFrom } from "../../lib/agent-task-progress";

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

type Props = {
  item: ToolItem;
  initiallyOpen?: boolean;
  project: string | null;
  onOpenDiff: (path: string) => void;
  agent?: string;
  session?: string;
};

function projectPath(project: string | null, path: string) {
  if (!project) return path;
  return relativeTo(project, path) ?? path.replaceAll("\\", "/");
}

function StatusIcon({ id, status, title }: { id: string; status: string; title?: string }) {
  if (status === "completed") return <CircleCheck id={id} size={12} className="shrink-0 text-emerald-400" />;
  if (status === "interrupted") return <CircleDashed id={id} size={12} className="shrink-0 text-zinc-500" aria-label="Turn ended without a final tool status" />;
  if (status === "failed") return <CircleX id={id} size={12} className="shrink-0 text-red-400" aria-label={title ?? "Tool failed"} />;
  if (status === "in_progress") return <Loader2 id={id} size={12} className="shrink-0 animate-spin text-sky-300" />;
  return <CircleDashed id={id} size={12} className="shrink-0 text-zinc-500" />;
}

function outputText(content: AcpToolContent[]) {
  return content
    .map((item) => (item.type === "content" && item.content && typeof item.content.text === "string" ? item.content.text : ""))
    .filter(Boolean)
    .join("\n");
}

function errorText(value: unknown, depth = 0): string | null {
  if (depth > 3 || value == null) return null;
  if (typeof value === "string") return value.trim() || null;
  if (Array.isArray(value)) return value.map((entry) => errorText(entry, depth + 1)).find(Boolean) ?? null;
  if (typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  for (const key of ["error", "message", "stderr", "detail", "reason"]) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    if (candidate && typeof candidate === "object") {
      const nested = errorText(candidate, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

export const ToolCallCard = memo(function ToolCallCard({ item, initiallyOpen = true, project, agent, session }: Props) {
  const [open, setOpen] = useState(initiallyOpen);
  const label = toolLabel(item);
  const Icon = KIND_ICONS[item.toolKind] ?? Wrench;
  const diffs = item.content.filter((content) => content.type === "diff" && content.path);
  const text = outputText(item.content);
  const task = useMemo(() => taskProgressFrom(item.rawOutput) ?? taskProgressFrom(text), [item.rawOutput, text]);
  const failure = item.status === "failed" ? (errorText(item.rawOutput) ?? text) || "Tool failed. Expand for available details." : null;
  const terminal = item.content.some((content) => content.type === "terminal");
  const id = `tool-${item.id.replace(/[^\w-]/g, "_")}`;
  const hasBody = text.length > 0 || terminal || (item.rawInput !== undefined && diffs.length === 0);

  return (
    <div id={id} className={cn("overflow-hidden rounded-lg border bg-zinc-900/20 text-xs", item.status === "failed" ? "border-red-500/30" : "border-zinc-800")}>
      <button
        id={`${id}-header`}
        type="button"
        aria-expanded={open}
        disabled={!hasBody}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full min-w-0 items-center gap-1 px-2 py-1.5 text-left hover:bg-zinc-800/40 disabled:hover:bg-transparent"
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
        <Icon id={`${id}-icon`} size={11} className="shrink-0 text-zinc-600" />
        <span id={`${id}-title`} className="min-w-0 flex-1 truncate text-zinc-400" title={failure ? `${label}: ${failure}` : label}>
          {label}
        </span>
        {item.status !== "completed" ? <StatusIcon id={`${id}-status`} status={item.status} title={failure ?? undefined} /> : null}
      </button>
      {project && task ? <TaskProgressCard id={`${id}-task`} project={project} initial={task} /> : null}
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
      {diffs.length > 0 ? (
        <div id={`${id}-diffs`} className="flex flex-col gap-1 px-2 pb-2">
          {diffs.map((content, index) => {
            const path = projectPath(project, content.path ?? "");
            const missing = content.oldText == null && content.newText == null;
            return (
              <FileChangeCard
                key={`${content.path}:${index}`}
                id={`${id}-diff-${index}`}
                path={path}
                oldText={content.oldText}
                newText={content.newText}
                missing={missing}
                onKeep={() => useAgents.getState().clearChanged(agent && session ? { agent, session } : undefined, path)}
                onCancel={() => {
                  if (project) void cancelAgentFileChange(project, path, content.oldText, agent && session ? { agent, session } : undefined);
                }}
              />
            );
          })}
        </div>
      ) : null}
      {failure ? (
        <p id={`${id}-error`} className="px-2 pb-1.5 pl-7 text-[11px] text-red-300" title={failure}>
          {failure.length > 240 ? `${failure.slice(0, 240)}…` : failure}
        </p>
      ) : null}
      {open && hasBody ? (
        <div id={`${id}-body`} className="flex flex-col gap-2 border-t border-zinc-800/70 px-2 py-1.5">
          {text ? (
            <pre id={`${id}-output`} className="max-h-64 overflow-auto font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap text-zinc-500">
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
