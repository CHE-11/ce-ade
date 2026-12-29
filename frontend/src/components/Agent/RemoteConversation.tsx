import { useEffect, useRef, useState } from "react";
import { Monitor, Server, WifiOff } from "lucide-react";
import type { ComposerTransfer } from "@/lib/composer-transfer";
import { emptyDraft, exchange, selectComputer, setRemoteDraft, trackSubmission, useComputers } from "@/lib/stores/remote-computers";
import { projectGitAccess } from "@/lib/git-client";
import { chatBlock, directText, localRole, ownerKey, permits } from "@/lib/remote/protocol";
import { Button } from "../Button";
import { Combobox } from "../Combobox";
import { TransferStatus } from "../Panels/ConnectPanel/ComputersView";
import { pickFiles } from "@/lib/remote/file-picker";
import { RemoteSendReview } from "./RemoteSendReview";

function useComputerRestriction(project: string | null) {
  const [result, setResult] = useState<{ project: string; reason: string }>();
  useEffect(() => {
    if (!project) return;
    let generation = 0;
    function refresh() {
      if (!project) return;
      const request = ++generation;
      void projectGitAccess(project).then(access => {
        if (request === generation) setResult({ project, reason: access === "withRemote" ? ""
          : access === "localOnly" ? "Local only (no Git remote)" : "Local only (not a Git repo)" });
      }, () => {
        if (request === generation) setResult({ project, reason: "Local only (Git check failed)" });
      });
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => { generation++; window.removeEventListener("focus", refresh); };
  }, [project]);
  return result?.project === project ? result.reason : undefined;
}

type Target = { project: string; agent: string; session: string; recordId?: string | null; id: string };
export function ExecutionComputerPicker({ id, project, agent, session, recordId, draft, value = "" }: Target & {
  draft?: () => ComposerTransfer; value?: string;
}) {
  useComputers(s => s.hasDevices ? s.version : 0);
  const agents = exchange.devices.filter(d => localRole(d) === "Controller");
  const reason = useComputerRestriction(agents.length && !value ? project : null) ?? "Checking Git…";
  if (!agents.length && !value) return null;
  if (reason && !value) return <span id={id+"-reason"} tabIndex={0} aria-label={reason}
    title={reason + ". Remote chats require a Git repository with a configured remote."}
    className="min-w-0 cursor-not-allowed rounded focus-visible:outline-sky-500">
    <button id={id} role="combobox" aria-label={"Execution computer. " + reason} aria-expanded={false}
      type="button" disabled className="pointer-events-none flex h-6 max-w-full items-center gap-1 px-1 text-xs text-zinc-400">
      <Monitor size={14} className="shrink-0"/><span id={id+"-local"} className="truncate">{reason}</span>
    </button>
  </span>;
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
        {d.name}{!exchange.links.has(d.id) ? " · Offline" : !permits(d, "sendPrompt") ? " · Chats off" : chatBlock(exchange.readiness.get(d.id)) ? " · Setup needed" : ""}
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
  const restriction = useComputerRestriction(project);
  useEffect(() => {
    if (restriction && useComputers.getState().targets[owner] === computer) {
      selectComputer(owner, "", project);
    }
  }, [restriction, owner, computer, project]);
  const readiness = exchange.readiness.get(computer);
  const withFiles = !!draft.paths.length || draft.includeProject;
  const direct = !!d && directText(d.rules, readiness, withFiles);
  const approval = readiness?.chats === "ask" || (withFiles && readiness?.files === "ask")
    || (d?.rules.receiveResponse !== "deny" && readiness?.replies === "ask");
  const receiptOnly = readiness?.replies === "deny" || d?.rules.receiveResponse === "deny";
  const history = exchange.history.filter(i => !i.incoming && i.owner === owner && i.peer === computer).reverse();
  const blocked = restriction === undefined ? "Checking Git…" : restriction || (!d || localRole(d) !== "Controller" ? "Agent unavailable. Choose another computer."
    : !connected ? "Offline. Reconnect in Connect to send."
    : !permits(d, "sendPrompt") ? "Enable Send chats for this Agent in Connect."
    : withFiles && !permits(d, "sendFiles") ? "Enable Send files in Connect or remove the attachments."
    : withFiles && readiness?.files === "deny" ? "The Agent cannot receive files. Remove attachments or enable its file inbox."
    : chatBlock(readiness));
  useEffect(() => {
    if (blocked && paths) review(undefined);
  }, [blocked, paths]);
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
    <header id={id+"-header"} className="flex flex-wrap items-center gap-2 border-b border-zinc-800 py-2">
      <span id={id+"-run"} className="font-medium">Run on</span>
      <ExecutionComputerPicker {...target} id={id+"-target"} value={computer}/>
      <span id={id+"-status"} role="status" className="text-zinc-400">
        {blocked ? "" : !readiness ? "Readiness unknown · " : approval ? "Agent approval required · " : "Ready · "}
        {receiptOnly ? "Receipt only · " : ""}Separate job per prompt
      </span>
    </header>
    <div id={id+"-history"} ref={scroll} role="log" aria-label="Remote jobs" className="min-h-0 flex-1 space-y-4 overflow-y-auto"
      onScroll={e => { const el=e.currentTarget; follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<40; }}>
      {history.map(i => <article id={id+"-job-"+i.id} key={i.id} className="space-y-2">
        <p id={id+"-prompt-"+i.id} className="whitespace-pre-wrap break-words rounded-md bg-zinc-800 p-2">{i.prompt}</p>
        <TransferStatus item={i}/>
        {i.text && <p id={id+"-reply-"+i.id} className="whitespace-pre-wrap break-words text-sm">{i.text}</p>}
      </article>)}
    </div>
    {(error || blocked) && restriction !== undefined && <p id={id+"-error"} role="alert" className="text-amber-400">{blocked || error}</p>}
    <div id={id+"-composer"} className="max-h-[70%] overflow-auto">
      {paths && d && !blocked ? <RemoteSendReview device={d} owner={owner} project={project} paths={paths} prompt={draft.text}
        sent={sent} close={() => review(undefined)}/> :
        <form id={id+"-form"} className="grid gap-2" onSubmit={e => {
          e.preventDefault();
          if (disabled || !d || useComputers.getState().drafts[key]?.pending) return;
          setError("");
          setRetry(false);
          if (direct && directText(d.rules, exchange.readiness.get(computer), withFiles)) {
            try { sent(exchange.submit(d, owner, draft.text, undefined, !receiptOnly)); }
            catch (error) { setError(String(error)); }
          } else review(draft.includeProject ? [...draft.paths,project] : draft.paths);
        }}>
          {uncertain && <label id={id+"-retry-label"} className="text-amber-400">
            <input id={id+"-retry"} type="checkbox" checked={retry} onChange={e => setRetry(e.target.checked)}/> No receipt yet. Send again even if this duplicates the job.
          </label>}
          {draft.paths.map((path,index) => <div id={id+"-path-"+index} key={path} className="flex min-w-0 items-center gap-2">
            <span id={id+"-filename-"+index} className="min-w-0 flex-1 truncate focus:whitespace-normal focus:break-all" dir="rtl" title={path} tabIndex={0}>{path}</span>
            <button id={id+"-remove-"+index} type="button" onClick={() => update({paths:draft.paths.filter(p => p!==path)})}>Remove</button>
          </div>)}
          <textarea id={id+"-draft"} ref={input} aria-label="Remote prompt" placeholder={"Message " + (d?.name ?? "computer")}
            className="min-h-20 resize-y rounded-md border border-zinc-700 bg-zinc-900 p-2 text-sm focus-visible:outline-sky-500"
            value={draft.text} maxLength={30000} onChange={e => { setRetry(false); update({text:e.target.value}); }}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault(); e.stopPropagation(); e.currentTarget.form?.requestSubmit();
              }
            }}/>
          <div id={id+"-actions"} className="flex flex-wrap items-center gap-2">
            <Button id={id+"-files"} size="xs" onClick={() => void attach(false)}>Attach files</Button>
            <Button id={id+"-folder"} size="xs" onClick={() => void attach(true)}>Folder</Button>
            <label id={id+"-include-label"}><input id={id+"-include"} type="checkbox" checked={draft.includeProject} onChange={e => update({includeProject:e.target.checked})}/> Include current project</label>
            <Button id={id+"-send"} type="submit" size="sm" variant="primary" className="ml-auto" disabled={disabled}>
              {draft.pending ? "Sending…" : direct ? "Send" : "Review and send"}
            </Button>
          </div>
        </form>}
    </div>
  </div>;
}
