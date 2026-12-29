import { useEffect, useRef, useState } from "react";
import { Monitor, Server, WifiOff } from "lucide-react";
import type { ComposerTransfer } from "@/lib/composer-transfer";
import { emptyDraft, exchange, selectComputer, setRemoteDraft, trackSubmission, useComputers } from "@/lib/stores/remote-computers";
import { localRole, ownerKey, permits } from "@/lib/remote/protocol";
import { Button } from "../Button";
import { Combobox } from "../Combobox";
import { TransferStatus } from "../Panels/ConnectPanel/ComputersView";
import { pickFiles } from "@/lib/remote/file-picker";
import { RemoteSendReview } from "./RemoteSendReview";

type Target = { project: string; agent: string; session: string; recordId?: string | null; id: string };
export function ExecutionComputerPicker({ id, project, agent, session, recordId, draft, value = "" }: Target & {
  draft?: () => ComposerTransfer; value?: string;
}) {
  useComputers(s => s.hasDevices ? s.version : 0);
  const agents = exchange.devices.filter(d => localRole(d) === "Controller");
  if (!agents.length && !value) return null;
  return <Combobox
    id={id}
    aria-label="Execution computer"
    className="h-6 max-w-48 gap-1 rounded border-0 bg-transparent px-1 font-normal text-zinc-200"
    value={value}
    searchable={agents.length >= 5}
    iconFor={computer => {
      if (!computer) return <Monitor aria-hidden size={14} className="shrink-0 text-zinc-400" />;
      return exchange.links.has(computer)
        ? <Server aria-hidden size={14} className="shrink-0 text-sky-400" />
        : <WifiOff aria-hidden size={14} className="shrink-0 text-zinc-400" />;
    }}
    onValueChange={computer => selectComputer(ownerKey(project, agent, session, recordId), computer, project, draft?.())}
  >
    <option id={id+"-local"} value="">This computer (local)</option>
    <optgroup id={id+"-agents"} label="Paired Agents">
      {value && !agents.some(d => d.id === value) && <option id={id+"-unavailable"} value={value} disabled>Agent unavailable</option>}
      {agents.map(d => <option id={id+"-"+d.id} key={d.id} value={d.id}>
        {d.name}{!exchange.links.has(d.id) ? " · Offline" : !permits(d, "sendPrompt") ? " · Chats off" : ""}
      </option>)}
    </optgroup>
  </Combobox>;
}
export function RemoteConversation({ owner, computer, visible, ...target }: Target & {
  owner: string; computer: string; visible: boolean;
}) {
  const { id, project } = target;
  const key = owner + computer;
  const version = useComputers(s => s.version);
  const draft = useComputers(s => s.drafts[key] ?? emptyDraft);
  const [paths, review] = useState<string[]>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const d = exchange.device(computer);
  const connected = exchange.links.has(computer);
  const history = exchange.history.filter(i => !i.incoming && i.owner === owner && i.peer === computer).reverse();
  const blocked = !d || localRole(d) !== "Controller" ? "Agent unavailable. Choose another computer."
    : !connected ? "Offline. Reconnect in Connect to send."
    : !permits(d, "sendPrompt") ? "Enable Send chats for this Agent in Connect." : "";
  const update = (patch: Partial<typeof draft>) => setRemoteDraft(key,{ ...draft, ...patch });
  useEffect(() => { if (visible && !paths) input.current?.focus(); },[visible,paths]);
  useEffect(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  },[version,visible]);
  async function attach(folder: boolean) {
    try {
      const picked = await pickFiles(folder);
      const current = useComputers.getState().drafts[key] ?? emptyDraft;
      if (picked.length) setRemoteDraft(key,{ ...current,paths:[...new Set([...current.paths,...picked])] });
    } catch (e) { setError(String(e)); }
  }
  function sent(accepted: Promise<boolean>) {
    follow.current = true;
    void trackSubmission(key, draft, accepted);
  }
  const uncertain = history.some(i => i.state === "unknown" && i.prompt === draft.text);
  const disabled = !!blocked || draft.pending || !draft.text.trim() || !!paths || (uncertain && !retry);
  return <div id={id} className="mx-auto flex min-h-0 w-full min-w-0 flex-1 flex-col gap-2 px-3 pb-3 text-xs text-zinc-200"
    style={{maxWidth:"min(100%, var(--chat-width))"}}>
    <header className="flex flex-wrap items-center gap-2 border-b border-zinc-800 py-2">
      <span className="font-medium">Run on</span>
      <ExecutionComputerPicker {...target} id={id+"-target"} value={computer}/>
      <span className="text-zinc-400">Each prompt starts a separate job</span>
    </header>
    <div ref={scroll} role="log" aria-label="Remote jobs" className="min-h-0 flex-1 space-y-4 overflow-y-auto"
      onScroll={e => { const el=e.currentTarget; follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<40; }}>
      {history.map(i => <article key={i.id} className="space-y-2">
        <p className="whitespace-pre-wrap break-words rounded-md bg-zinc-800 p-2">{i.prompt}</p>
        <TransferStatus item={i}/>
        {i.text && <p className="whitespace-pre-wrap break-words text-sm">{i.text}</p>}
      </article>)}
    </div>
    {(error || blocked) && <p role="alert" className="text-amber-400">{error || blocked}</p>}
    <div className="max-h-[70%] overflow-auto">
      {paths && d ? <RemoteSendReview device={d} owner={owner} project={project} paths={paths} prompt={draft.text}
        sent={sent} close={() => review(undefined)}/> :
        <form className="grid gap-2" onSubmit={e => {
          e.preventDefault();
          if (!disabled) {
            setRetry(false);
            review(draft.includeProject ? [...draft.paths,project] : draft.paths);
          }
        }}>
          {uncertain && <label className="text-amber-400">
            <input id={id+"-retry"} type="checkbox" checked={retry} onChange={e => setRetry(e.target.checked)}/> No receipt yet. I checked the Agent computer and want to submit again.
          </label>}
          {draft.paths.map(path => <div key={path} className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate focus:whitespace-normal focus:break-all" dir="rtl" title={path} tabIndex={0}>{path}</span>
            <button type="button" onClick={() => update({paths:draft.paths.filter(p => p!==path)})}>Remove</button>
          </div>)}
          <textarea ref={input} id={id+"-draft"} aria-label="Remote prompt" placeholder={"Message " + (d?.name ?? "computer")}
            className="min-h-20 resize-y rounded-md border border-zinc-700 bg-zinc-900 p-2 text-sm focus-visible:outline-sky-500"
            value={draft.text} maxLength={30000} onChange={e => { setRetry(false); update({text:e.target.value}); }}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault(); e.stopPropagation(); e.currentTarget.form?.requestSubmit();
              }
            }}/>
          <div className="flex flex-wrap items-center gap-2">
            <Button id={id+"-files"} size="xs" onClick={() => void attach(false)}>Attach files</Button>
            <Button id={id+"-folder"} size="xs" onClick={() => void attach(true)}>Folder</Button>
            <label><input type="checkbox" checked={draft.includeProject} onChange={e => update({includeProject:e.target.checked})}/> Include current project</label>
            <Button id={id+"-send"} type="submit" size="sm" variant="primary" className="ml-auto" disabled={disabled}>
              {draft.pending ? "Sending…" : "Review and send"}
            </Button>
          </div>
        </form>}
    </div>
  </div>;
}
