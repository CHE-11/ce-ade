import { useEffect, useRef, useState } from "react";
import { sessionKey, useSessionSlice, useAgents } from "../../lib/stores/agents";
import { messageOf } from "../../lib/tree";

export function useChatRename(project: string | null, agent: string, sessionName: string, scope: string) {
  const sessions = useAgents((state) => state.sessions);
  const activeAgent = useAgents((state) => state.active.agent);
  const savedId = useSessionSlice(sessionKey(agent, sessionName), session => session?.recordId);
  const listed = activeAgent === agent ? sessions.find((item) => item.name === sessionName) ?? null : null;
  const recordId = listed?.recordId ?? savedId;
  const [rename, setRename] = useState<string | null>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const skipRename = useRef(false);
  useEffect(() => setRename(null), [project, agent, sessionName]);
  useEffect(() => {
    if (rename == null) return;
    renameRef.current?.focus();
    renameRef.current?.select();
  }, [rename != null]);
  const startRename = () => {
    skipRename.current = false;
    setRename(listed?.title?.trim() || listed?.requestSummary?.trim() || sessionName);
  };

  const commitRename = () => {
    if (skipRename.current) {
      skipRename.current = false;
      return;
    }
    skipRename.current = true;
    const value = rename;
    setRename(null);
    if (value == null || !project || !recordId) return;
    const next = value.trim();
    if (next === (listed?.title?.trim() ?? "")) return;
    void useAgents.getState().renameChat(project, agent, sessionName, recordId, next).catch((caught: unknown) => {
      useAgents.getState().showNotice(messageOf(caught));
    });
  };
  const input = rename == null ? null : (
    <input
      id={scope + "-session-rename"}
      ref={renameRef}
      value={rename}
      aria-label="Chat name"
      spellCheck={false}
      onChange={(event) => setRename(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commitRename();
        } else if (event.key === "Escape") {
          event.preventDefault();
          skipRename.current = true;
          setRename(null);
        }
      }}
      onBlur={commitRename}
      className="h-6 min-w-0 max-w-48 rounded bg-zinc-800 px-1.5 text-xs text-zinc-100 outline-none focus:ring-1 focus:ring-sky-500"
    />
  );
  return { input, startRename, recordId, listed };
}
