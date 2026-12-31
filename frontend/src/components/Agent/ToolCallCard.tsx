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
  MessageCircleQuestion,
  MoveRight,
  SquareTerminal,
  Trash2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { memo, useMemo, useState } from "react";
import { outputText, errorText } from "../../lib/agent-commands";
import { reviewPath, toolLocations } from "../../lib/agent-edits";
import { cancelAgentFileChange } from "../../lib/agent-file-change";
import { startupWarning, toolLabel } from "../../lib/agent-transcript-rows";
import { cn } from "../../lib/cn";
import { relativeTo } from "../../lib/paths";
import { historyItems, useAgents, type ToolItem } from "../../lib/stores/agents";
import { agentHistoryDetail } from "../../lib/agent-client";
import { messageOf } from "../../lib/tree";
import { useEditor } from "../../lib/stores/editor";
import { useTurns } from "../../lib/turn-changes";
import { fileKey } from "../../lib/changes-model";
import { FileChangeCard } from "./FileChangeCard";
import { ChatImage } from "./ChatImage";
import { TaskProgressCard } from "./TaskProgressCard";
import { questionSummaryFrom } from "../../lib/agent-questions";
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
  if (typeof path !== "string" || !path) return "";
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

export const ToolCallCard = memo(function ToolCallCard({ item: source, initiallyOpen = true, project, agent, session }: Props) {
  const [open, setOpen] = useState(initiallyOpen && !source.deferred);
  const [detail, setDetail] = useState<{ source: ToolItem; item?: ToolItem; error?: string }>();
  const current = detail?.source === source ? detail : undefined;
  const item = current?.item ?? source;
  const captured = useTurns(state => state.turns.find(t => t.project === project && t.revision === item.turnId));
  const loading = !!current && !current.item && !current.error;
  async function toggle() {
    if (!item.deferred) return setOpen(value => !value);
    if (!project || !agent || !session || loading) return;
    setDetail({ source });
    try {
      const page = await agentHistoryDetail(project, agent, session, item.deferred);
      const [tool] = historyItems(page);
      if (tool?.kind !== "tool" || tool.id !== source.id) throw new Error("Tool details unavailable.");
      setDetail(previous => previous?.source === source ? { source, item: tool } : previous);
      setOpen(true);
    } catch (error) {
      setDetail(previous => previous?.source === source ? { source, error: messageOf(error) } : previous);
    }
  }
  const label = toolLabel(item);
  const text = outputText(item.content);
  const questionSummary = useMemo(() => questionSummaryFrom(item, text), [item.title, item.status, item.rawInput, item.rawOutput, text]);
  const Icon = questionSummary ? MessageCircleQuestion : (KIND_ICONS[item.toolKind] ?? Wrench);
  const locations = toolLocations(item.locations);
  const diffs = item.content.filter((content) => content?.type === "diff" && typeof content.path === "string" && content.path);
  const task = useMemo(() => taskProgressFrom(item.rawOutput) ?? taskProgressFrom(text), [item.rawOutput, text]);
  const failure = item.status === "failed" ? (errorText(item.rawOutput) ?? text) || "Tool failed. Expand for available details." : null;
  const terminal = item.content.some((content) => content.type === "terminal");
  const id = `tool-${item.id.replace(/[^\w-]/g, "_")}`;
  if (startupWarning(item)) {
    return (
      <p id={id} role="status" className="break-words text-xs text-amber-300">
        {label}
      </p>
    );
  }
  const hasBody = !!item.deferred || (!questionSummary && (text.length > 0 || terminal || (item.rawInput !== undefined && diffs.length === 0)));

  return (
    <div id={id} className={cn("overflow-hidden rounded-lg border bg-zinc-900/20 text-xs", item.status === "failed" ? "border-red-500/30" : "border-zinc-800")}>
      <button
        id={`${id}-header`}
        type="button"
        aria-expanded={open}
        disabled={!hasBody || loading}
        aria-busy={loading}
        onClick={toggle}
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
        {loading && <Loader2 className="motion-safe:animate-spin" size={12} aria-label="Loading tool details" />}
      </button>
      {current?.error && <p role="alert" className="px-2 pb-2 text-amber-400">{current.error} Select the tool to retry.</p>}
      {project && task ? <TaskProgressCard id={`${id}-task`} project={project} initial={task} /> : null}
      {item.images?.length ? (
        <div id={`${id}-images`} role="group" aria-label={`Images from ${label}`} className="flex flex-wrap gap-2 px-2 pb-2">
          {item.images.map((src, index) => (
            <ChatImage key={index} src={src} project={project} small alt={`${label} · Image ${index + 1}`} />
          ))}
        </div>
      ) : null}
      {questionSummary ? (
        <div id={`${id}-questions`} className="flex flex-col gap-1.5 border-t border-zinc-800/70 px-2.5 py-2 text-xs">
          {questionSummary.status === "waiting" ? (
            <p className="text-sky-300">Waiting for your answer…</p>
          ) : questionSummary.status === "skipped" ? (
            <p className="text-zinc-500 italic">Skipped — agent continued with defaults</p>
          ) : null}
          {questionSummary.items.map((entry, index) => (
            <div key={index} className="flex flex-col gap-0.5">
              {entry.question ? <p className="text-zinc-300">{entry.question}</p> : null}
              {entry.answers.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {entry.answers.map((answer, aIndex) => (
                    <span key={aIndex} className="rounded bg-sky-500/15 px-1.5 py-0.5 text-xs text-sky-200">
                      {answer}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
          {questionSummary.note ? (
            <p className="text-xs text-zinc-400">Note: {questionSummary.note}</p>
          ) : null}
        </div>
      ) : null}
      {locations.length > 0 ? (
        <div id={`${id}-locations`} className="flex flex-wrap gap-1 px-2 pb-1.5 pl-7">
          {locations.slice(0, 8).map((location, index) => {
            const path = projectPath(project, location.path);
            return (
              <button
                id={`${id}-location-${index}`}
                key={`${location.path}:${location.line ?? 0}:${index}`}
                type="button"
                onClick={() => useEditor.getState().openFile(path, { line: location.line ?? undefined, column: 1, preview: true })}
                className="max-w-full truncate rounded bg-zinc-800/80 px-1.5 py-0.5 font-mono text-xs text-sky-300 hover:bg-zinc-700"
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
            const file = captured?.files.find(f => f.repo === project && f.path === path);
            return (
              <FileChangeCard
                key={`${content.path}:${index}`}
                id={`${id}-diff-${index}`}
                path={path}
                onReview={file ? () => useEditor.getState().openChanges({ mode: "turn", turn: item.turnId, target: fileKey(file) }) : undefined}
                oldText={content.oldText}
                newText={content.newText}
                onKeep={!reviewPath(path) ? undefined : () => useAgents.getState().clearChanged(agent && session ? { agent, session } : undefined, path)}
                onCancel={!reviewPath(path) ? undefined : async () => {
                  if (!project || content.oldText === undefined || content.newText === undefined) return;
                  await cancelAgentFileChange(project, path, {
                    oldText: content.oldText, newText: content.newText, source: "agent",
                  }, agent && session ? { agent, session } : undefined);
                }}
              />
            );
          })}
        </div>
      ) : null}
      {failure && !(open && hasBody && failure.trim() === text.trim()) ? (
        <p id={`${id}-error`} className="px-2 pb-1.5 pl-7 text-xs text-red-300" title={failure}>
          {failure.length > 240 ? `${failure.slice(0, 240)}…` : failure}
        </p>
      ) : null}
      {open && hasBody ? (
        <div id={`${id}-body`} className="flex flex-col gap-2 border-t border-zinc-800/70 px-2 py-1.5">
          {text ? (
            <pre id={`${id}-output`} className="max-h-64 overflow-auto font-mono text-xs leading-relaxed whitespace-pre-wrap text-zinc-500">
              {text.length > 8000 ? `${text.slice(0, 8000)}\n…` : text}
            </pre>
          ) : null}
          {terminal && !text ? (
            <p id={`${id}-terminal`} className="text-xs text-zinc-500">
              The agent ran this in a terminal.
            </p>
          ) : null}
          {item.rawInput !== undefined && diffs.length === 0 ? (
            <details id={`${id}-input`} className="text-xs text-zinc-500">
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
