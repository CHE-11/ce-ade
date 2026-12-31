import { useEffect, useId, useRef, useState } from "react";
import { bytes } from "@/lib/remote/file-picker";
import type { ComputerSelection, ExchangeFile } from "../../../../types/git";
import { computerFiles } from "@/lib/git-client";
import { exchange } from "@/lib/stores/remote-computers";
import { permits, sizeOf } from "@/lib/remote/protocol";
import type { Device } from "@/lib/remote/exchange";
import { Button } from "../Button";

export function FileList({ files, selected, toggle }: {
  files: ExchangeFile[]; selected?: Set<number>; toggle?: (index: number) => void;
}) {
  return <ul className="max-h-40 overflow-auto rounded bg-zinc-950 p-1">
    {files.map((file,index) => <li key={index}>
      <label className="flex min-w-0 items-start gap-2 px-1 py-0.5 hover:bg-zinc-800">
        {toggle && <input type="checkbox" className="mt-0.5" checked={selected?.has(index)} onChange={() => toggle(index)} />}
        <span className="min-w-0 flex-1 break-all" dir="auto">{file.path}</span>
        <span className="shrink-0 text-zinc-400">{bytes(file.size)}</span>
      </label>
    </li>)}
  </ul>;
}

type Props = {
  config?:import("../../../../types/git").RemoteTurnConfiguration;
  linked?:string; returnFor?:string; task?: import("../../../../types/git").ComputerTask; repo?: string;
  device: Device; paths: string[]; owner?: string; prompt?: string; project?: string;
  cancel?: () => void; close: () => void; sent?: (accepted: Promise<boolean>) => void;
};
export function RemoteSendReview({ linked, config, device: d, paths, project, task, repo, prompt = "", owner = "", returnFor, close, cancel, sent }: Props) {
  const id = useId();
  const [selection, setSelection] = useState<ComputerSelection>();
  const [selected, select] = useState(new Set<number>());
  const [error, setError] = useState("");
  const [revision] = useState(d.revision);
  const [responses, setResponses] = useState(!!config || !!task || d.rules.receiveResponse === "allow");
  const transferred = useRef(false);
  const review = useRef<HTMLElement>(null);
  useEffect(() => { review.current?.focus(); }, []);
  const preparing = paths.length > 0 && !selection;
  useEffect(() => {
    setSelection(undefined);
    setError("");
    if (!paths.length || revision !== d.revision || !permits(d, "sendFiles")) return;
    let disposed = false;
    let token = "";
    void computerFiles.prepare(project ?? null,paths).then(result => {
      token = result.token;
      if (disposed) return void computerFiles.abort(token);
      setSelection(result);
      select(new Set(result.files.map((_,index) => index)));
    }).catch(e => { if (!disposed) setError(String(e)); });
    return () => {
      disposed = true;
      if (token && !transferred.current) void computerFiles.abort(token);
    };
  }, [paths, project, d, d.revision, revision]);
  const files = selection?.files.filter((_,index) => selected.has(index)) ?? [];
  const blocked = !exchange.links.has(d.id) ? "Computer offline. Reconnect in Connect."
    : revision !== d.revision ? "Permissions changed. Review again."
    : paths.length && !permits(d, "sendFiles") ? "File sending is denied. Remove files or change permissions."
    : prompt && !permits(d, "sendPrompt") ? "Sending chats is disabled in Connect." : "";
  function send() {
    if (blocked || preparing || transferred.current) return;
    try {
      const accepted = exchange.submit(d, owner, prompt, selection, responses, selected, task, repo, returnFor,config,linked);
      transferred.current = true;
      sent?.(accepted);
      close();
    } catch (e) { setError(String(e)); }
  }
  return <section ref={review} tabIndex={-1} onKeyDown={e => {
    if (e.key === "Escape") { e.stopPropagation(); (cancel ?? close)(); }
  }} role="region" aria-label="Review transfer" className="grid min-w-0 gap-2 border-t border-zinc-700 py-3 text-xs">
    <strong className="break-all font-medium">{prompt ? "Run on " : "Send to "}{d.name}</strong>
    {prompt && <p className="max-h-28 overflow-auto whitespace-pre-wrap break-words">{prompt}</p>}
    {preparing && !error && !blocked && <p role="status">Checking files…</p>}
    {task && repo && <p id={id+"-repository"} className="break-all text-zinc-400">Controller repository · {repo}</p>}
    {task && <p id={id+"-task"}>Run {task.mode} on {task.base.branch} at {task.base.head.slice(0,8)}{task.base.dirty ? " · Send local work first or synchronize this branch" : ""}{task.mode === "publish" ? " · Check, review, commit and push a task branch for approval" : ""}</p>}
    {linked && <p>Use linked workspace {linked.slice(0,8)}. Local edits made after the handoff stay on this computer.</p>}
    {selection && <>
      <p>{files.length} of {selection.files.length} files · {bytes(sizeOf(files))}</p>
      <FileList files={selection.files} selected={selected} toggle={index => {
        const next = new Set(selected);
        if (next.has(index)) next.delete(index); else next.add(index);
        select(next);
      }} />
      <p className="text-zinc-400">Only checked files will be sent. Review for secrets. Ignored and protected paths are excluded.</p>
    </>}
    {prompt && <>
      <p id={id+"-execution"} className="text-zinc-400">{config?config.provider+" · "+(config.model||"Provider default")+" · "+config.workMode:"Agent defaults"} · Isolated working copy. Conflicting files are kept separately. Originals stay intact.</p>
      {permits(d, "receiveResponse") && <label id={id+"-reply-label"} className="flex items-center gap-2">
        <input id={id+"-reply"} disabled={!!config || !!task} type="checkbox" checked={responses} onChange={e => setResponses(e.target.checked)} /> Receive replies if the Agent allows them
      </label>}
      {!responses && <p>Submission receipt only</p>}
    </>}
    {(blocked || error) && <p role="alert" className="break-words text-red-400">{blocked || error}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button id={id+"-back"} size="sm" onClick={cancel ?? close}>Cancel</Button>
      <Button id={id+"-send"} variant="primary" size="sm" disabled={!!blocked || preparing || (!!paths.length && !files.length)}
        onClick={send}>{prompt ? files.length ? "Transfer and run" : "Run remotely" : "Send files"}</Button>
    </div>
  </section>;
}
