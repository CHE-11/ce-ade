import { useEffect, useState } from "react";
import type { AgentSession } from "../../../../types/agents";
import type { PortableTranscript } from "../../../../types/git";
import { listen } from "@tauri-apps/api/event";
import { savedChats } from "@/lib/git-client";
import { useSettings } from "@/lib/stores/settings";
import { messageOf } from "@/lib/tree";

type Group = { closedRecords?: string[]; name: string; sessions: AgentSession[]; error: string | null };
export type ChatListItem = AgentSession & { transcript?: PortableTranscript };

export function loadSavedChats(project: string, groups: Group[], projectTree = false) {
  const records = groups.flatMap(group => [
    ...group.sessions.map(session => session.recordId),
    ...(group.closedRecords ?? []),
  ].filter(Boolean).map((id): [string, string] => [group.name, id]));
  return savedChats(project, records, [], projectTree);
}

// Only merge for presentation. Local session operations must never receive portable IDs.
export function withSavedChats(groups: Group[], items: PortableTranscript[], projectTree = false) {
  const merged = new Map(groups.map(group => [group.name, { ...group, sessions: [...group.sessions] as ChatListItem[] }]));
  for (const transcript of items) {
    const { agent, id, title, updatedAt, archived } = transcript;
    const group = merged.get(agent) ?? { name: agent, sessions: [] as ChatListItem[], error: null };
    if (projectTree && archived && transcript.localRecord) {
      group.sessions = group.sessions.filter(session => session.recordId !== transcript.localRecord);
    }
    if (transcript.replacedRecords?.length) {
      group.sessions = group.sessions.filter(session => !transcript.replacedRecords?.includes(session.recordId));
    }
    // An archived continuation still replaces its ancestors in the project tree.
    if (transcript.localRecord || (projectTree && archived)) continue;
    group.sessions.push({
      name: "saved:" + id, recordId: "", title: title.trim() || "Untitled chat", cwd: "",
      createdAt: transcript.createdAt, lastUsedAt: updatedAt, closed: archived, requestSummary: null, transcript,
    });
    merged.set(agent, group);
  }
  return [...merged.values()];
}

export function watchSavedChats(update: () => void) {
  const stop = listen("agent-transcripts-changed", update).catch(() => undefined);
  const timer = setInterval(update, 30000);
  window.addEventListener("focus", update);
  window.addEventListener("online", update);
  return () => {
    void stop.then(off => off?.());
    clearInterval(timer);
    window.removeEventListener("focus", update);
    window.removeEventListener("online", update);
  };
}

export function useSavedChats(project: string | null, local: Group[], projectTree = false) {
  const folder = useSettings(state => state.settings?.settingsFolder);
  const [result, setResult] = useState<{ project: string; items: PortableTranscript[]; error?: string }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!project) return;
    let ticket = 0;
    let disposed = false;
    const update = async () => {
      if (disposed) return;
      const request = ++ticket;
      try {
        const items = await loadSavedChats(project, local, projectTree);
        if (!disposed && ticket === request) setResult({ project, items });
      } catch (error) {
        if (!disposed && ticket === request) setResult({ project, items: [], error: messageOf(error) });
      }
    };
    void update();
    const stop = watchSavedChats(update);
    return () => {
      disposed = true;
      stop();
    };
  }, [project, local, folder, revision, projectTree]);
  const current = result?.project === project ? result : undefined;
  return { items: current?.items, error: current?.error, refresh: () => setRevision(n => n + 1) };
}
