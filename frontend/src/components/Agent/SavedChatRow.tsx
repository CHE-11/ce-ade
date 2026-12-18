import { Loader2, MonitorDown } from "lucide-react";
import { useState, type CSSProperties } from "react";
import type { AgentSession } from "../../../../types/agents";
import type { PortableTranscript } from "../../../../types/git";
import { savedChats, summarizeSavedChat, transcriptSettings } from "@/lib/git-client";
import { continueTranscript, useAgents } from "@/lib/stores/agents";
import { useEditor } from "@/lib/stores/editor";
import { absoluteTime, relativeTime } from "@/lib/time";
import { cn } from "@/lib/cn";

export function loadSavedChats(project: string, groups: { name: string; sessions: AgentSession[] }[], copy?: string[]) {
  const records = groups.flatMap(group => group.sessions.filter(s => s.recordId)
    .map((s): [string, string] => [group.name, s.recordId]));
  return savedChats(project, records, copy);
}

type Props = {
  id: string;
  project: string;
  item: PortableTranscript;
  enabled: boolean;
  style?: CSSProperties;
  activate?: () => Promise<boolean>;
  onError: (message: string) => void;
};

export function SavedChatRow({ id, project, item, enabled, style, activate, onError }: Props) {
  const [busy, setBusy] = useState(false);
  async function resume() {
    setBusy(true);
    try {
      if (activate && !(await activate())) return;
      const { contextChars, path } = await transcriptSettings();
      if (useAgents.getState().project !== project) return;
      const summary = await summarizeSavedChat({
        project, projectId: item.projectId, agent: item.agent, transcriptId: item.id, contextChars, destination: path,
      });
      const name = continueTranscript(project, item, summary);
      if (name) useEditor.getState().openAgent(item.agent, name);
    } catch (error) {
      if (useAgents.getState().project === project) onError(String(error));
    } finally {
      setBusy(false);
    }
  }

  const action = busy ? "Summarizing chat…" : enabled
    ? "Summarize with " + item.agent + " and continue on this computer in a new draft"
    : "Enable " + item.agent + " to continue";
  const Icon = busy ? Loader2 : MonitorDown;
  return (
    <button id={id} type="button" disabled={busy || !enabled} style={style}
      title={[item.title, item.agent, item.updatedAt && absoluteTime(item.updatedAt), action].filter(Boolean).join(" · ")}
      aria-busy={busy} aria-label={item.title + " — " + action}
      onClick={event => { event.stopPropagation(); void resume(); }}
      className={cn("flex w-full min-w-0 items-center gap-2 text-left text-zinc-300 hover:bg-zinc-800/60 hover:text-white focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-400 disabled:opacity-60",
        !style && "px-3 py-1.5 text-xs")}>
      <Icon id={id + "-continue"} size={14} className={cn("shrink-0 text-sky-400", busy && "animate-spin")} />
      <span id={id + "-title"} className="min-w-0 flex-1 truncate">{busy ? "Summarizing… " : !style ? "Summarize into a new draft" : ""}{style && item.title}</span>
      {item.archived && <span id={id + "-archived"} className="text-[10px] text-zinc-500">Closed</span>}
      <span id={id + "-agent"} className="max-w-20 truncate text-[10px] text-zinc-400">{item.agent}</span>
      {item.updatedAt && <time id={id + "-time"} dateTime={item.updatedAt} className="shrink-0 text-[10px] tabular-nums text-zinc-400">{relativeTime(item.updatedAt)}</time>}
    </button>
  );
}
