import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import type { AgentSession } from "../../../../../types/agents";
import type { AgentHistoryHit, AgentHistoryMatch } from "../../../../../types/git";
import { agentHistoryContext, agentHistorySearch } from "../../../lib/agent-client";
import { chatLabel } from "../../../lib/agent-summary";
import { messageOf } from "../../../lib/tree";

type Match = { agent: string; session: AgentSession; seq: number; revision: string };
type Props = {
  project: string;
  query: string;
  groups: { name: string; sessions: AgentSession[] }[];
  onOpen: (agent: string, session: AgentSession) => void;
};

function Context({ project, hit, close, open }: {
  project: string; hit: Match; close: () => void; open: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<AgentHistoryMatch[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let disposed = false;
    void agentHistoryContext(project, hit.agent, hit.session.name, hit.session.recordId, hit.seq, hit.revision)
      .then(items => { if (!disposed) setRows(items); })
      .catch(e => { if (!disposed) setError(messageOf(e)); });
    return () => { disposed = true; node.close(); };
  }, [hit, project]);
  useEffect(() => {
    dialog.current?.querySelector("[data-match]")?.scrollIntoView({ block: "center" });
  }, [rows]);
  return (
    <dialog ref={dialog} id="agent-search-context" aria-labelledby="agent-search-context-title"
      onCancel={close} className="m-auto w-[min(38rem,90vw)] rounded-lg border border-zinc-700 bg-zinc-900 p-3 text-zinc-200 shadow-xl backdrop:bg-black/40">
      <div className="flex items-center gap-2">
        <h3 id="agent-search-context-title" className="min-w-0 flex-1 truncate text-sm font-medium">{chatLabel(hit.session)}</h3>
        <button className="rounded px-2 py-1 text-xs hover:bg-zinc-800" onClick={close}>Close</button>
        <button className="rounded bg-zinc-800 px-2 py-1 text-xs hover:bg-zinc-700" onClick={open}>Open chat</button>
      </div>
      <div className="mt-2 max-h-[65vh] overflow-auto text-sm">
        {error ? <p role="alert">{error}</p> : !rows.length ? <p role="status">Loading message…</p> : null}
        {rows.map(row => (
          <div key={row.seq} data-match={row.seq === hit.seq ? "" : undefined}
            className="border-l-2 border-transparent p-2 data-match:border-sky-400 data-match:bg-zinc-800">
            <p className="text-xs text-zinc-400">{row.kind === "user" ? "You" : hit.agent}{row.seq === hit.seq && " · Match"}</p>
            <p className="mt-1 whitespace-pre-wrap break-words">{row.text}</p>
          </div>
        ))}
      </div>
    </dialog>
  );
}

// Mounted only for the active project and keyed by query. The local title
// filter stays interactive while the optional full-text projection catches up.
export function MessageMatches({project,query,groups,onOpen}: Props) {
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [results, setResults] = useState<{ agent: string; hits: AgentHistoryHit[]; more: boolean }[]>([]);
  const [preview, setPreview] = useState<Match>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const stop = listen<string>("agent-history-indexed", event => {
      if (event.payload === project) setRevision(v => v+1);
    }).catch(() => undefined);
    return () => { void stop.then(fn => fn?.()); };
  }, [project]);
  useEffect(() => {
    let disposed = false;
    const timer = window.setTimeout(async () => {
      const replies = await Promise.allSettled(groups.filter(g => g.sessions.some(s => s.recordId)).map(async g =>
        ({ agent:g.name, ...await agentHistorySearch(project, g.name, query, page * 50) })));
      if (disposed) return;
      setResults(replies.flatMap(r => r.status === "fulfilled" ? [r.value] : []));
      setFailed(replies.some(r => r.status === "rejected"));
    }, 180);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [groups, project, query, page, revision]);
  const matches: Match[] = results.flatMap(({agent,hits}) => {
    const group = groups.find(g => g.name === agent);
    return hits.flatMap(hit => {
      const session = group?.sessions.find(s => s.recordId === hit.recordId && s.name === hit.name);
      return session && hit.seq !== null ? [{agent,session,seq:hit.seq,revision:hit.revision}] : [];
    });
  });
  const more = results.some(result => result.more);
  if (!matches.length && !page && !more && !failed) return null;
  return (
    <section className="mb-2 border-b border-zinc-800 px-2 pb-2 text-xs" aria-label="Message matches">
      <div className="flex items-center gap-2 px-1 py-1 text-zinc-400">
        <span className="flex-1">Messages</span>
        {page > 0 && <button className="hover:text-zinc-200" onClick={() => setPage(page-1)}>Previous</button>}
        {more && <button className="hover:text-zinc-200" onClick={() => setPage(page+1)}>Next</button>}
      </div>
      {failed && <p role="status" className="p-1 text-zinc-400">Some message results are unavailable. Chat titles are still searchable.</p>}
      {matches.map(hit => (
        <button key={JSON.stringify([hit.agent,hit.session.recordId])} type="button"
          title={chatLabel(hit.session)} className="flex h-7 w-full items-center gap-2 rounded px-1 text-left hover:bg-zinc-800 focus-visible:outline-2"
          onClick={() => setPreview(hit)}>
          <span className="min-w-0 flex-1 truncate">{chatLabel(hit.session)}</span>
          <span className="shrink-0 text-zinc-400">{hit.agent}</span>
        </button>
      ))}
      {preview && matches.some(hit => hit.agent === preview.agent && hit.session.recordId === preview.session.recordId &&
        hit.seq === preview.seq && hit.revision === preview.revision) &&
        <Context project={project} hit={preview} close={() => setPreview(undefined)}
          open={() => { setPreview(undefined); onOpen(preview.agent,preview.session); }} />}
    </section>
  );
}
