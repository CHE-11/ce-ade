import { useId, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { cn } from "@/lib/cn";
import { ArrowDownLeft, ArrowUpRight, ChevronRight, FileUp, Folder, Inbox, Monitor, Plus, RotateCw } from "lucide-react";
import type { relayClient } from "../../../../../companion/src/lib/relay";
import { computerFiles, revealInExplorer } from "@/lib/git-client";
import { filePath } from "@/lib/paths";
import { chatBlock, localRole, permits, roleActions, sizeOf } from "@/lib/remote/protocol";
import type { Device, Item } from "@/lib/remote/exchange";
import { useRemoteText } from "../../Agent/useRemoteText";
import { cancelPairing, connectionLabel, exchange, joinComputer, joining, reconnect, useComputers } from "@/lib/stores/remote-computers";
import { showToast } from "@/lib/stores/toasts";
import { Button } from "../../Button";
import { bytes, pickFiles } from "@/lib/remote/file-picker";
import { FileList, RemoteSendReview } from "../../Agent/RemoteSendReview";

const field = "h-7 min-w-0 rounded border border-zinc-700 bg-zinc-900 px-1 text-xs text-zinc-100 focus-visible:outline-sky-500";
function attempt(action: () => unknown) {
  try { void Promise.resolve(action()).catch(e => showToast(String(e))); }
  catch (e) { showToast(String(e)); }
}
type SelectComputer = (device: Device, trigger: HTMLButtonElement) => void;

function ComputerRow({ device: d, ready, select }: { device: Device; ready: boolean; select: SelectComputer }) {
  const id = useId();
  const [paths, setPaths] = useState<string[]>([]);
  const [inspect, setInspect] = useState(false);
  const offline = !exchange.links.has(d.id);
  const role = localRole(d);
  const controller = role === "Controller";
  const remote = exchange.readiness.get(d.id);
  const canSend = permits(d, "sendFiles");
  const noAccess = !roleActions[role].some(action => permits(d, action));
  const needsInbox = (permits(d, "receivePrompt") || permits(d, "receiveFiles")) && !d.inbox;
  const needsProvider = permits(d, "receivePrompt") && !d.managed && !d.provider;
  const setup = noAccess ? "Set up access" : needsInbox ? "Choose an inbox" : needsProvider ? "Choose a provider" : "";
  function summary() {
    if (!controller && !exchange.available) return "Remote work disabled";
    if (d.paused) return "Disconnected";
    if (setup) return setup;
    const active=exchange.history.filter(i=>i.peer===d.id && ["running","queued"].includes(i.state)).length;
    const providers=exchange.catalogs?.get(d.id)?.providers.map(p=>p.agent).join(", ");
    if(controller && providers)return providers+(active?" · "+active+" active":"");
    if(d.managed)return active?active+" active":"Available for remote work";
    if (permits(d, "sendPrompt")) {
      if (offline) return "Outgoing chats enabled";
      if (!remote) return "Agent readiness unknown";
      const blocked = chatBlock(remote);
      if (blocked) return blocked;
      if (remote.chats === "ask" || (remote.replies === "ask" && permits(d, "receiveResponse"))) return "Agent approval required";
      return remote.replies === "deny" || !permits(d, "receiveResponse") ? "Receipt only" : "Chats and replies";
    }
    if (permits(d, "receivePrompt")) {
      return (d.rules.receivePrompt === "ask" ? "Ask before running" : "Run with") + " " + (d.provider === "codex" ? "Codex" : "Claude");
    }
    if (permits(d, "receiveFiles")) return canSend ? "Send and receive files" : "Receive files";
    return canSend ? "Send files" : "Chats off";
  }
  const canReconnect = offline && ready && (controller || d.paused);
  return <section id={"computer-"+d.id} className="min-w-0 border-b border-zinc-800 py-1">
    <button id={id+"-summary"} type="button" title={"Manage " + d.name}
      className="group flex w-full min-w-0 items-center gap-2.5 rounded-md px-1 py-2 text-left hover:bg-zinc-800/60 focus-visible:bg-zinc-800/60"
      onClick={event => select(d, event.currentTarget)}>
      <Monitor size={17} className="shrink-0 text-zinc-400"/>
      <span id={id+"-identity"} className="min-w-0 flex-1">
        <span id={id+"-heading"} className="flex items-baseline justify-between gap-2">
          <bdi id={id+"-name"} className="min-w-0 truncate font-medium text-zinc-100 group-focus-visible:whitespace-normal">{d.name}</bdi>
          <span id={id+"-connection"} className={cn("flex max-w-[55%] shrink-0 items-center gap-1.5", offline ? "text-zinc-400" : "text-emerald-400")}>
            <span id={id+"-dot"} className={cn("size-1.5 shrink-0 rounded-full", offline ? "bg-zinc-500" : "bg-current")}/>
            {connectionLabel(d)}
          </span>
        </span>
        <span id={id+"-status"} role="status" className="mt-1 block text-zinc-400">
          {controller ? "Agent" : "Controller"} · <span id={id+"-capabilities"} className={cn(setup && "text-sky-400")}>{summary()}</span>
        </span>
      </span>
      <ChevronRight size={15} className="shrink-0 text-zinc-400"/>
    </button>

    {controller && !offline && permits(d,"sendPrompt") && <Button id={id+"-chat"} size="xs" className="mb-2 ml-8"
      onClick={()=>attempt(async()=>{
        const {startConnectedChat}=await import("../../Agent/startConnectedChat");
        await startConnectedChat(d);
      })}>Open chat</Button>}
    <details id={id+"-actions"} className="ml-8 text-xs text-zinc-400">
      <summary id={id+"-more"} className="cursor-pointer py-1 hover:text-zinc-200">Activity and transfers</summary>
    {controller && !offline && permits(d,"sendPrompt") && exchange.capabilities?.get(d.id)?.sync &&
      <select id={id+"-sync"} aria-label={"Sync repository on "+d.name} value="" className={cn(field,"ml-2 mb-2 max-w-36")}
        onChange={e=>{
          const action=e.target.value as "status"|"clone"|"pull"|"fresh";
          attempt(async()=> (await import("../../Agent/startConnectedChat")).startConnectedChat(d,action));
        }}>
        <option id={id+"-sync-label"} value="">Sync repository…</option>
        <option id={id+"-sync-status"} value="status">Check sync</option>
        <option id={id+"-sync-clone"} value="clone">Clone on Agent</option>
        <option id={id+"-sync-pull"} value="pull">Pull latest</option>
        <option id={id+"-sync-fresh"} value="fresh">Fresh clone</option>
      </select>}
    {exchange.history?.some(i=>i.peer===d.id && i.prompt) && <>
      <Button id={id+"-inspect"} variant="ghost" size="xs" aria-expanded={inspect} onClick={()=>setInspect(!inspect)}>{inspect?"Hide jobs":"Inspect jobs"}</Button>
      {inspect && <div id={id+"-jobs"} className="max-h-64 overflow-auto divide-y divide-zinc-800 px-2">
        {exchange.history.filter(i=>i.peer===d.id && i.prompt).map(i=><TransferStatus key={i.id} item={i}/>)}
      </div>}
    </>}
    {canReconnect && <Button id={id+"-reconnect"} size="xs" className="mb-2 ml-8" onClick={() => attempt(() => reconnect(d))}>
      <RotateCw size={12}/>{controller ? "Reconnect" : "Allow reconnection"}
    </Button>}
    {canSend && !offline && <div id={id+"-send-files"} className="flex flex-wrap items-center gap-2 pb-2 pl-8">
      {[false,true].map(folder => <Button id={id+"-pick-"+folder} key={String(folder)} size="xs"
        disabled={!!paths.length || remote?.files === "deny"}
        onClick={() => attempt(async () => setPaths(await pickFiles(folder)))}>
        {folder ? <Folder size={13}/> : <FileUp size={13}/>}{folder ? "Send folder" : "Send files"}
      </Button>)}
      {remote?.files === "deny" && <span id={id+"-files-off"} className="text-zinc-400">Agent file inbox unavailable</span>}
    </div>}
    {!!paths.length && <RemoteSendReview device={d} paths={paths} close={() => setPaths([])}/>}
    </details>
  </section>;
}

function ReceivedText({item,id}:{item:Item;id:string}) {
  useRemoteText(useMemo(()=>[item],[item]));
  return item.text ? <p id={id} className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{item.text}</p> : null;
}

export function TransferStatus({item:i}: {item:Item}) {
  const id = useId();
  const [review, setReview] = useState<string[]>([]);
  const d = exchange.device(i.peer);
  const total = sizeOf(i.files);
  const working = ["receiving","sending","waiting"].includes(i.state);
  return <div id={id} className="grid min-w-0 gap-1 py-2 text-xs">
    <p id={id+"-transfer"} role="status" className="break-words text-zinc-400">{i.incoming ? "From" : "To"} {i.name} · {i.state === "accepted" ? "Submission received" : i.state}
      {!!i.files.length && " · " + i.files.length + " files · " + bytes(total)}</p>
    {i.prompt && <p id={id+"-job"} title={i.prompt} className="truncate">{i.prompt.split("\n")[0]} · {i.stages?.at(-1) ?? i.state}</p>}
    {working && total > 0 && <progress id={id+"-progress"} className="h-1 w-full" value={i.progress} max={total}/>}
    {i.error && <p id={id+"-error"} role="alert" className="break-all text-red-400">{i.error}</p>}
    {i.incoming && <details id={id+"-review"} open={i.state === "approval" || undefined}>
      <summary id={id+"-review-label"} className="cursor-pointer">{i.prompt ? "Review job" : "Review files"}</summary>
      {i.task && <p id={id+"-task"} className="text-amber-400">Requested workflow · {i.task.mode} · {i.task.base.branch} at {i.task.base.head.slice(0,8)}</p>}
      {i.prompt && <p id={id+"-prompt"} className="max-h-40 overflow-auto whitespace-pre-wrap break-words py-1">{i.prompt}</p>}
      {!!i.files.length && <FileList files={i.files}/>}
      {i.path && <p id={id+"-path"} className="break-all py-1 text-zinc-400">{i.path}</p>}
      <ReceivedText item={i} id={id+"-text"}/>
      {!!i.result?.conflicts.length && <p id={id+"-conflicts"}>Incoming versions saved separately for {i.result.conflicts.join(", ")}. Host originals were preserved.</p>}
    </details>}
    <div id={id+"-transfer-actions"} className="flex flex-wrap gap-1 empty:hidden">
      {i.state === "approval" && <>
        <Button id={id+"-allow"} size="xs" variant="primary" onClick={() => void exchange.approve(i,i.responses)}>
          {i.responses ? "Allow and return text" : "Allow once"}
        </Button>
        {i.responses && !i.task && <Button id={id+"-only"} size="xs" onClick={() => void exchange.approve(i,false)}>Receipt only</Button>}
      </>}
      {(working || i.state === "approval" || (i.incoming && (i.state === "running" || i.state === "queued"))) &&
        <Button id={id+"-cancel"} size="xs" onClick={() => exchange.cancel(i)}>{i.state === "approval" ? "Decline" : "Cancel"}</Button>}
      {i.path && <>
        <Button id={id+"-show"} size="xs" onClick={() => attempt(() => revealInExplorer(i.path!))}>Show in folder</Button>
        <Button id={id+"-save"} size="xs" onClick={() => attempt(async () => {
          const dest = await open({directory:true,multiple:false});
          if (dest) showToast("Saved in " + await computerFiles.save(i.path!,dest,i.files));
        })}>Save a copy</Button>
      </>}
      {i.result && <Button id={id+"-workspace"} size="xs" onClick={() => attempt(() => revealInExplorer(i.result!.workspace))}>Show workspace</Button>}
      {d && !!i.result?.changed.length && <Button id={id+"-return"} size="xs" disabled={!permits(d, "sendFiles")}
        onClick={() => setReview(i.result!.changed.map(file => filePath(i.result!.workspace,file.path)))}>Send results</Button>}
    </div>
    {d && !!review.length && <RemoteSendReview device={d} paths={review} returnFor={i.conversation ? i.id : undefined} project={i.result?.workspace} close={() => setReview([])}/>}
  </div>;
}

export function ComputersView({relay, controllerOnly = false, mobilePairing, select}: {
  relay?: ReturnType<typeof relayClient>; controllerOnly?: boolean; mobilePairing: boolean; select: SelectComputer;
}) {
  useComputers(()=>JSON.stringify([exchange.available,exchange.devices.map(d=>[d.id,d.revision,d.name,d.paused,connectionLabel(d),exchange.readiness.get(d.id),exchange.catalogs?.get(d.id)?.providers.map(p=>p.agent)]),
    exchange.history.map(i=>[i.id,i.state,i.progress,i.pending?.length,i.stages?.at(-1)]),joining?.relay.state.status,joining?.relay.state.match]));
  const [code,setCode] = useState("");
  const [adding, setAdding] = useState(false);
  const [agent, setAgent] = useState(false);
  const state = relay?.state;
  const active = exchange.devices.length;
  const client = joining?.relay.state;
  const pairing = !!state?.computerInvite || !!client;
  const canJoin = !!state?.ready || controllerOnly;
  const approvals = exchange.history.filter(item => item.state === "approval").length;
  const controllers=exchange.devices.filter(d=>!d.owner);
  const enabled = exchange.available;
  return <section id="connect-computers" className="min-w-0 pt-3">
    {controllers.length>0 && <div id="computer-availability" className="mb-3 flex items-center justify-between gap-2 border-b border-zinc-800 pb-3">
      <span id="computer-availability-label">{enabled?"Available for remote work":"Remote work disabled"}</span>
      <Button id="computer-availability-toggle" size="sm" onClick={()=>attempt(()=>exchange.setAvailable(!enabled))}>
        {enabled?"Disable Connect":"Enable Connect"}
      </Button>
    </div>}
    <div id="computer-heading" className="flex min-h-7 flex-wrap items-center justify-between gap-2">
      <h3 id="connect-computers-title" tabIndex={-1} className="flex items-center gap-2 font-medium text-zinc-100">
        {active ? "Paired computers" : "Pair a computer"}
        {!!active && <span id="computer-count" className="font-normal tabular-nums text-zinc-400">{active}</span>}
      </h3>
      {!!active && canJoin && !pairing && <Button id="computer-add" size="sm" variant={adding ? "ghost" : "secondary"}
        aria-expanded={adding} onClick={() => setAdding(!adding)}>
        {!adding && <Plus size={14}/>}{adding ? "Cancel" : "Pair computer"}
      </Button>}
    </div>
    {!canJoin && <p id="computer-offline" className="pb-2 text-zinc-400">
      Connect to the relay to use paired computers.
    </p>}
    {relay && state && (canJoin || client) && (!active || adding || pairing) && <div id="computer-pairing" className="grid min-w-0 gap-3 border-b border-zinc-800 py-3">
      {!pairing && <>
        <p id="computer-roles" className="text-zinc-400">What do you want to do on this computer?</p>
        <div id="computer-roles-choice" role="group" aria-labelledby="computer-roles" className="grid grid-cols-2 gap-2">
          {["Controller", "Agent"].map((name, index) => <button id={"computer-role-"+index} key={name}
            type="button" disabled={!!index && !state.ready} title={index && !state.ready ? "Register this desktop to run chats here" : undefined}
            aria-pressed={(agent && state.ready) === !!index} onClick={()=>setAgent(!!index)}
            className={cn("grid min-w-0 justify-items-start gap-1 rounded-md border p-2.5 text-left disabled:opacity-50", (agent && state.ready) === !!index
              ? "border-sky-500 bg-sky-950/40 text-zinc-100" : "border-zinc-700 text-zinc-300 hover:bg-zinc-800")}>
            <span id={"computer-role-title-"+index} className="flex items-center gap-1 font-medium">
              {index ? <ArrowDownLeft size={14}/> : <ArrowUpRight size={14}/>}{index ? "Run chats" : "Send chats"}
            </span>
            <span id={"computer-role-name-"+index} className="text-zinc-400">{name}</span>
          </button>)}
        </div>
        {!agent || !state.ready ? <form id="computer-controller" className="grid min-w-0 gap-1" onSubmit={e => {
          e.preventDefault();
          if (mobilePairing || code.length !== 9) return;
          attempt(() => { joinComputer(code); setCode(""); setAdding(false); });
        }}>
          <label id="computer-code-label" htmlFor="computer-code" className="font-medium">
            Pairing code
            <span id="computer-controller-purpose" className="my-1 block font-normal leading-5 text-zinc-400">On the other computer, choose Run chats (Agent) and show its code.</span>
          </label>
          <div id="computer-controller-actions" className="flex flex-wrap gap-2">
            <input id="computer-code" className={cn(field,"w-28 flex-auto px-2 font-mono")} inputMode="numeric" placeholder="9-digit code"
              aria-label="Nine-digit code from Agent" disabled={mobilePairing} value={code} autoComplete="off"
              onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 9))}/>
            <Button id="computer-join" variant="primary" size="sm" type="submit" disabled={mobilePairing || code.length !== 9}>Pair Agent</Button>
          </div>
        </form> : <div id="computer-agent" className="grid min-w-0 gap-1">
          <p id="computer-agent-label" className="font-medium">
            Pairing code
            <span id="computer-agent-purpose" className="my-1 block font-normal leading-5 text-zinc-400">On the other computer, choose Send chats (Controller) and enter this code.</span>
          </p>
          <Button id="computer-invite" size="sm" disabled={mobilePairing} variant="primary" onClick={() => attempt(() => { relay.invite(true); setAdding(false); })}>
            Show code for Controller
          </Button>
        </div>}
        {mobilePairing && <p id="computer-pair-busy" role="status" className="text-zinc-400">Finish pairing your phone or tablet first.</p>}
      </>}
      {state.computerInvite && <>
        <p id="computer-agent-role" className="font-medium">This computer is the Agent</p>
        {state.match ? <>
          <p id="computer-match" role="status" className="break-words">Only approve <bdi id="computer-controller-name">{state.name}</bdi> as Controller if both computers show <strong id="computer-match-code" className="font-mono">{state.match}</strong>.</p>
          <Button id="computer-approve" size="sm" variant="primary" onClick={() => attempt(() => relay.approve(state.match,true))}>Codes match · Pair Controller</Button>
        </> : state.offer ? <>
          <strong id="computer-offer-code" className="select-all rounded-md bg-zinc-900 py-3 text-center font-mono text-lg tracking-wider">{state.offer.code.match(/.{1,3}/g)?.join(" ")}</strong>
          <p id="computer-offer-hint" className="text-zinc-400">On your primary computer, enter this code under Controller in Connect within five minutes.</p>
        </> : <p id="computer-offer-wait" role="status">Creating pairing code…</p>}
        <Button id="computer-reject" size="xs" onClick={() => relay.cancelInvite()}>Cancel pairing</Button>
      </>}
      {client && <>
        <p id="computer-controller-role" className="font-medium">This computer is the Controller</p>
        <p id="computer-join-status" role="status">{client.match ? "Approve on the Agent only if it also shows " + client.match + "." : client.status}</p>
        <Button id="computer-join-cancel" size="xs" onClick={cancelPairing}>Cancel pairing</Button>
      </>}
    </div>}
    {exchange.devices.map(d => <ComputerRow key={d.id} device={d} select={select} ready={d.owner ? canJoin : !!state?.ready}/>)}
    {!!exchange.history.length && <details id="computer-history" open className="group/history min-w-0 divide-y divide-zinc-800">
      <summary id="computer-history-toggle" className="flex cursor-pointer list-none items-center gap-2 rounded py-3 hover:bg-zinc-800/50 focus-visible:outline-sky-500">
        <Inbox size={15} className="shrink-0 text-zinc-400"/>
        <h4 id="computer-history-title" className="flex-1 font-medium">Inbox and activity</h4>
        <span id="computer-history-count" className={approvals ? "text-sky-400" : "text-zinc-400"}>
          {approvals ? approvals + " to review" : exchange.history.length}
        </span>
        <ChevronRight size={14} className="shrink-0 text-zinc-400 group-open/history:rotate-90"/>
      </summary>
      {exchange.history.map(i => <TransferStatus key={i.peer+i.id} item={i}/>)}
    </details>}
  </section>;
}
