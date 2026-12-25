import { useMemo } from "react";
import { fileKey, totals, type ChangeFile } from "../../lib/changes-model";
import { rememberTurn, reportedFiles, useTurns } from "../../lib/turn-changes";
import type { SessionState } from "../../lib/stores/agents";
import { useEditor } from "../../lib/stores/editor";

export function Counts({ files }: { files: ChangeFile[] }) {
  const { added, removed, unknown } = totals(files);
  return <span className="inline-flex shrink-0 gap-1 text-[11px] tabular-nums">
    {unknown < files.length && <><span className="text-emerald-400">+{added}</span><span className="text-red-400">−{removed}</span></>}
    {unknown > 0 && <span title="Some line counts are unavailable" className="text-zinc-500">…</span>}
  </span>;
}

export function TurnChangesSummary({ session, project, end, id }: {
  session: SessionState; project: string; end: number; id: string;
}) {
  const items = session.items;
  const tail = items[end];
  const live = session.running?.turnId === tail.turnId;
  const range = useMemo(() => {
    let start = end;
    while (start > 0 && items[start].kind !== "user" && items[start-1].turnId === tail.turnId) start--;
    const first = items[start];
    const revision = tail.turnId !== "history" ? tail.turnId : first.kind === "user" && first.id.startsWith("turn-")
      ? first.id : JSON.stringify([project,session.key,session.recordId,first.id]);
    return { start, revision, label: first.kind === "user" ? first.text : "Recorded edits" };
  }, [items, end, tail.turnId, session.key, session.recordId, project]);
  const turn = useTurns(state => state.turns.find(t => t.project === project && t.agent === session.agent &&
    t.session === session.name && (!t.record || !session.recordId || t.record === session.recordId) && t.revision === range.revision));
  const files = useMemo(() => turn && !turn.partial ? turn.files :
    [...(turn?.files ?? []), ...reportedFiles(project, items.slice(range.start, end+1)).filter(f =>
      !turn?.files.some(g => g.repo === f.repo && g.path === f.path))], [turn, project, items, range.start, end]);
  if (!files.length && !turn?.partial) return null;
  function review(file?: ChangeFile) {
    if (!turn || files.length !== turn.files.length) rememberTurn(project,session.agent,session.name,
      range.revision,range.label,files,true,session.recordId);
    useEditor.getState().openChanges({ mode: "turn", turn: range.revision, target: file && fileKey(file) });
  }
  return <div id={id} className="mt-2 flex items-start gap-2 border-t border-zinc-800 py-1 text-xs">
    <details className="min-w-0 flex-1">
      <summary className="cursor-pointer py-1 text-zinc-300">{files.length} {files.length === 1 ? "file" : "files"} {live ? "reported so far" : "changed"} {" "}
        <Counts files={files} /> {turn?.partial ? " · Partial" : !turn ? " · Tool reports" : ""}
      </summary>
      {files.map(f => <button key={fileKey(f)} title={f.repo + "/" + f.path} disabled={live}
        className="flex w-full gap-2 rounded px-2 py-1 text-left hover:bg-zinc-800" onClick={() => review(f)}>
        <span className="min-w-0 flex-1 truncate">{f.repo !== project && f.repo.split(/[\\/]/).pop() + " / "}{f.path}</span>
        <Counts files={[f]} />
      </button>)}
    </details>
    {!live && files.length > 0 && <button className="rounded px-2 py-1 text-sky-400 hover:bg-zinc-800" onClick={() => review()}>Review ↗</button>}
  </div>;
}
