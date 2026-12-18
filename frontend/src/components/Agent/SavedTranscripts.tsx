import { SavedChatRow } from "./SavedChatRow";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentSession } from "../../../../types/agents";
import { listenAiChatChanged } from "../../lib/chat-client";
import { agentTranscripts, transcriptSettings } from "../../lib/git-client";
import { useSettings } from "../../lib/stores/settings";
import { useEditor } from "../../lib/stores/editor";
import { continueTranscript, useAgents } from "../../lib/stores/agents";
import { messageOf } from "../../lib/tree";

export function SavedTranscripts({ project, agents, query, local, tree = false }: {
  project: string; agents: string[]; query: string; local: { name: string; sessions: AgentSession[] }[]; tree?: boolean;
}) {
  const [items, setItems] = useState<Awaited<ReturnType<typeof agentTranscripts>>>([]);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const [localIds, setLocalIds] = useState(new Set<string>());
  const folder = useSettings(state => state.settings?.settingsFolder);
  const ticket = useRef(0);
  const writing = useRef(false);
  const refresh = useCallback(async (remove?: string) => {
    if (writing.current) return;
    writing.current = !!remove;
    const request = ++ticket.current;
    try {
      const info = await transcriptSettings();
      if (request !== ticket.current || folder !== useSettings.getState().settings?.settingsFolder) return;
      const next = await agentTranscripts(project, [], undefined, undefined, info.path, remove);
      if (request !== ticket.current || folder !== useSettings.getState().settings?.settingsFolder) return;
      setItems(next);
      setError("");
    } catch (reason) {
      if (request === ticket.current) setError(messageOf(reason));
    } finally {
      writing.current = false;
    }
  }, [project, folder]);

  useEffect(() => {
    setItems([]);
    let disposed = false;
    const update = () => { if (!disposed) void refresh(); };
    update();
    const stop = listenAiChatChanged(update).catch(() => undefined);
    const timer = setInterval(update, 30000);
    window.addEventListener("focus", update);
    window.addEventListener("online", update);
    return () => {
      disposed = true;
      ticket.current++;
      void stop.then(off => off?.());
      clearInterval(timer);
      window.removeEventListener("focus", update);
      window.removeEventListener("online", update);
    };
  }, [refresh, folder]);

  // Match the portable ID from agent_transcripts.rs without exposing native record IDs.
  const projectId = items[0]?.projectId;
  const [expanded, setExpanded] = useState<string>();
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void Promise.all(local.flatMap(group => group.sessions.filter(s => s.recordId).map(async session => {
      const bytes = new TextEncoder().encode([projectId, group.name, session.recordId].join("\0"));
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    }))).then(ids => { if (!cancelled) setLocalIds(new Set(ids)); })
      .catch(() => { if (!cancelled) setLocalIds(new Set()); });
    return () => { cancelled = true; };
  }, [local, projectId]);

  const needle = query.trim().toLocaleLowerCase();
  const shared = items.filter(item => !localIds.has(item.id) && (!tree || !item.archived) &&
    (item.agent + " " + item.title).toLocaleLowerCase().includes(needle));
  const prefix = tree ? "tree-" : "";
  if (!error && !shared.length) return null;
  return <section id={prefix + "saved-transcripts"} className="px-3 py-1 text-xs text-zinc-300">
    {error && <p id={prefix + "saved-transcript-error"} role="alert" className="text-red-300">{error}</p>}
    {shared.map(item => {
      const text = expanded === item.id ? item.messages.map(m => m.role + ": " + m.text).join("\n\n") : "";
      const id = prefix + "saved-" + item.id;
      return <details id={id} key={id} className="my-2" open={expanded === item.id}
        onToggle={event => {
          if (event.currentTarget.open) setExpanded(item.id);
          else setExpanded(old => old === item.id ? undefined : old);
        }}>
        <summary id={id + "-title"} className="cursor-pointer">{item.agent} &middot; {item.title}{item.runningOn?.length ? " (running)" : ""}{item.archived && " (archived)"}</summary>
        {item.runningOn?.length ? <p id={id + "-running"} className="text-amber-300">Running on {item.runningOn.join(", ")}</p> : null}
        {item.parentId && <p id={id + "-parent"} className="text-zinc-400">Continued from {items.find(parent => parent.id === item.parentId)?.title ?? "a shared chat"}</p>}
        <p id={id + "-source"} className="my-1 text-zinc-400">{[item.sourceDevice, item.updatedAt].filter(Boolean).join(" - ")}</p>
        {item.receivedBy?.length ? <p id={id + "-seen"}>Received by {item.receivedBy.join(", ")}</p> : null}
        {!item.title.endsWith(" (conflict)") && <button id={id + "-delete"} type="button" className="my-1 text-red-300"
          onClick={() => { if (confirmDelete === item.id) {
            setConfirmDelete(undefined);
            void refresh(item.id);
          } else setConfirmDelete(item.id); }}>
          {confirmDelete === item.id ? "Confirm deletion on all computers" : "Delete shared copy"}
        </button>}
        {confirmDelete === item.id && <button id={id + "-cancel"} type="button" className="ml-2" onClick={() => setConfirmDelete(undefined)}>Cancel</button>}
        <pre id={id + "-body"} className="my-2 max-h-80 overflow-auto whitespace-pre-wrap break-words select-text">{text}</pre>
        <button id={id + "-continue"} type="button" disabled={!agents.includes(item.agent)} className="text-sky-300 disabled:text-zinc-500"
          onClick={() => {
            if (useAgents.getState().project !== project) return;
            const name = continueTranscript(project, item);
            if (name) useEditor.getState().openAgent(item.agent, name);
          }}>Continue on this machine</button>
        <p id={id + "-review"} className="text-zinc-400">Review the last 16,000 characters in a new draft before sending.</p>
        <SavedChatRow id={id + "-summary"} project={project} item={item} enabled={agents.includes(item.agent)} onError={setError} />
      </details>;
    })}
  </section>;
}
