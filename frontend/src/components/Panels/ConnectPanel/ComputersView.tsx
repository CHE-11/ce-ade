import { useId, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { cn } from "@/lib/cn";
import { ChevronRight, FileUp, Folder, Monitor, Plus } from "lucide-react";
import type { relayClient } from "../../../../../companion/src/lib/relay";
import { computerFiles, revealInExplorer } from "@/lib/git-client";
import { filePath } from "@/lib/paths";
import { chatBlock, denied, localRole, maxFiles, maxMiB, permits, roleActions, sizeOf, type Action, type Rule, type Rules } from "@/lib/remote/protocol";
import type { Device, Item } from "@/lib/remote/exchange";
import { cancelPairing, connectionLabel, disconnect, exchange, joinComputer, joining, reconnect, useComputers } from "@/lib/stores/remote-computers";
import { showToast } from "@/lib/stores/toasts";
import { Button } from "../../Button";
import { bytes, pickFiles } from "@/lib/remote/file-picker";
import { FileList, RemoteSendReview } from "../../Agent/RemoteSendReview";

const labels: Record<Action,string> = {
  sendPrompt: "Send chats", receivePrompt: "Incoming chats",
  sendFiles: "Send files", receiveFiles: "Receive files",
  sendResponse: "Send replies", receiveResponse: "Receive replies",
};
const field = "h-7 min-w-0 rounded border border-zinc-700 bg-zinc-900 px-1 text-xs text-zinc-100 focus-visible:outline-sky-500";
function attempt(action: () => unknown) {
  try { void Promise.resolve(action()).catch(e => showToast(String(e))); }
  catch (e) { showToast(String(e)); }
}
function ComputerPermissions({ device: d }: { device: Device }) {
  const id = useId();
  const [paths, setPaths] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const update = (patch: Partial<Device>) => attempt(() => exchange.update(d,patch));
  const chooseFolder = (key: "project" | "inbox") => attempt(async () => {
    const path = await open({directory:true, multiple:false});
    if (path) update({ [key]:path });
  });
  const offline = !exchange.links.has(d.id);
  const role = localRole(d);
  const controller = role === "Controller";
  const peerRole = controller ? "Agent" : "Controller";
  const actions = roleActions[role];
  const presets: Record<string, Partial<Rules>> = {
    "Deny all": {},
    "File drop": { receiveFiles: "allow" },
    "Chats only": controller ? { sendPrompt: "allow" } : { receivePrompt: "allow" },
    "Chats and replies": controller
      ? { sendPrompt: "allow", receiveResponse: "allow" }
      : { receivePrompt: "allow", sendResponse: "allow" },
  };
  const preset = Object.keys(presets).find(name => actions.every(a => d.rules[a] === (presets[name][a] ?? "deny")));
  const remote = exchange.readiness.get(d.id);
  const [expanded, setExpanded] = useState(d.revision === 1 && preset === "Deny all");
  const chatStatus = controller
    ? !permits(d, "sendPrompt") ? "Outgoing chats off"
      : offline ? "Chats offline" : !remote ? "Agent readiness unknown"
      : chatBlock(remote) || (remote.chats === "ask" || (remote.replies === "ask" && permits(d, "receiveResponse"))
        ? "Agent approval required" : remote.replies === "deny" || !permits(d, "receiveResponse")
          ? "Ready · Receipt only" : "Ready for chats and replies")
    : !permits(d, "receivePrompt") ? "Incoming chats are off"
      : !d.inbox ? "Choose an inbox" : !d.provider ? "Choose a provider"
      : (d.rules.receivePrompt === "ask" ? "Ask before running" : "Run with") + " " + (d.provider === "codex" ? "Codex" : "Claude");
  return <section id={"computer-"+d.id} className="grid min-w-0 gap-2 border-t border-zinc-800 py-3 first:border-0">
    <button id={id+"-summary"} type="button" aria-expanded={expanded} aria-controls={id+"-settings"}
      className="flex min-w-0 items-center gap-2 rounded py-1 text-left hover:bg-zinc-800/50"
      onClick={() => setExpanded(!expanded)}>
      <Monitor size={16} className="shrink-0 text-zinc-400"/>
      <span id={id+"-identity"} className="min-w-0 flex-1">
        <span id={id+"-heading"} className="flex flex-wrap items-baseline gap-x-2">
          <bdi id={id+"-name"} className="font-medium text-zinc-100">{d.name}</bdi>
          <span id={id+"-connection"} className={offline ? "text-zinc-400" : "text-emerald-400"}>{connectionLabel(d)}</span>
        </span>
        <span id={id+"-status"} role="status" className="mt-0.5 block text-zinc-400">{peerRole} · {chatStatus}</span>
      </span>
      <ChevronRight size={14} className={cn("shrink-0 text-zinc-400", expanded && "rotate-90")}/>
    </button>
    {permits(d, "sendFiles") && <div id={id+"-send-files"} className="flex flex-wrap items-center gap-2 pl-6">
      {[false,true].map(folder => <Button id={id+"-pick-"+folder} key={String(folder)} size="xs"
        disabled={offline || !!paths.length || remote?.files === "deny"}
        onClick={() => attempt(async () => setPaths(await pickFiles(folder)))}>
        {folder ? <Folder size={13}/> : <FileUp size={13}/>}{folder ? "Send folder" : "Send files"}
      </Button>)}
      {remote?.files === "deny" && <span id={id+"-files-off"} className="text-zinc-400">Agent file inbox unavailable</span>}
    </div>}
    {!!paths.length && <RemoteSendReview device={d} paths={paths} close={() => setPaths([])}/>}
    <div id={id+"-settings"} hidden={!expanded} className="grid min-w-0 gap-2 pl-2 [&[hidden]]:hidden @min-[360px]:pl-6">
      {preset === "Deny all" && <p id={id+"-setup"} className="text-zinc-400">{controller
        ? "For remote chats, choose Chats and replies. Select this Agent in a chat for a Git project with a remote."
        : "To run without prompting here, choose Chats and replies, an inbox and a provider."}</p>}
      <p id={id+"-warning"} className="text-zinc-400">Presets replace permissions and stop active jobs.</p>
      <label id={id+"-preset-label"} className="flex items-center justify-between gap-2">Access preset
        <select id={id+"-preset"} className={field} value={preset ?? "Custom"} onChange={e => update({rules:{ ...denied, ...presets[e.target.value] }})}>
          <option id={id+"-custom"} disabled>Custom</option>
          {Object.keys(presets).map((name, index) => <option id={id+"-preset-"+index} key={name}>{name}</option>)}
        </select>
      </label>
      <details id={id+"-customize"}>
        <summary id={id+"-permissions"} className="cursor-pointer py-1 text-zinc-300">Individual permissions</summary>
        <div id={id+"-rules"} className="grid gap-1">
          {actions.map(a => <label id={id+"-"+a+"-label"} key={a} className="flex items-center justify-between gap-2">{labels[a]}
            <select id={id+"-"+a} className={field} value={d.rules[a]} onChange={e => update({ rules: { ...d.rules, [a]:e.target.value as Rule } })}>
              <option id={id+"-"+a+"-deny"} value="deny">Deny</option>
              <option id={id+"-"+a+"-ask"} value="ask">Ask every time</option>
              <option id={id+"-"+a+"-allow"} value="allow">Allow</option>
            </select>
          </label>)}
        </div>
      </details>
      {permits(d, "sendResponse") && <p id={id+"-reply-hint"} className="text-zinc-300">Replies can include file contents even when file sharing is off.</p>}
      {(permits(d, "receiveFiles") || permits(d, "receivePrompt")) && <>
        <div id={id+"-inbox-row"} className="mt-1 flex flex-wrap items-center justify-between gap-1">
          <p id={id+"-storage"} className="font-medium">{controller ? "File inbox" : "Job inbox"}</p>
          <Button id={id+"-inbox"} size="xs" onClick={() => chooseFolder("inbox")}>{d.inbox ? "Change folder" : "Choose inbox"}</Button>
        </div>
        <p id={id+"-folder"} title={d.inbox} tabIndex={0} dir={d.inbox ? "rtl" : undefined}
          className="truncate text-left text-zinc-400 focus:whitespace-normal">{d.inbox || "Choose a folder outside your projects."}</p>
        <details id={id+"-limits"}>
          <summary id={id+"-limits-title"} className="cursor-pointer text-zinc-400">Limits · {d.limit} MiB · {d.count} files</summary>
          {(["limit","count"] as const).map(k => <label id={id+"-label-"+k} key={k} className="flex items-center justify-between gap-2">
            {k === "limit" ? "Maximum MiB" : "Maximum files"}
            <input id={id+"-"+k} type="number" className={cn(field,"w-20")} defaultValue={d[k]} min={1} max={k === "limit" ? maxMiB : maxFiles}
              onBlur={e => {
                const n = Number(e.target.value);
                if (e.target.validity.valid && n > 0 && n !== d[k]) update({[k]:n});
                e.target.value = String(d[k]);
              }}/>
          </label>)}
        </details>
      </>}
      {permits(d, "receivePrompt") && <>
        <label id={id+"-provider-label"} className="mt-1 flex flex-wrap items-center justify-between gap-1">Provider
          <select id={id+"-provider"} className={field} value={d.provider} onChange={e => update({provider:e.target.value as Device["provider"],edit:false})}>
            <option id={id+"-disabled"} value="">Disabled</option>
            <option id={id+"-codex"} value="codex">Codex · Read only</option>
            <option id={id+"-claude"} value="claude">Claude</option>
          </select>
        </label>
        {d.provider === "claude" && <label id={id+"-edit-label"}><input id={id+"-edit"} type="checkbox" checked={d.edit} onChange={e => update({edit:e.target.checked})}/> Allow edits to the working copy within local limits</label>}
        <p id={id+"-workspace-info"} className="break-all text-zinc-400">{d.project ? "Use a filtered copy of " + d.project : "Each job uses its own workspace."}</p>
        <div id={id+"-workspace-actions"} className="flex flex-wrap gap-1">
          <Button id={id+"-project"} size="xs" onClick={() => chooseFolder("project")}>Approve project</Button>
          {d.project && <Button id={id+"-remove"} size="xs" onClick={() => update({project:null})}>Clear</Button>}
        </div>
      </>}
      <details id={id+"-manage"} className="min-w-0">
        <summary id={id+"-manage-label"} className="cursor-pointer py-1">Manage connection</summary>
        <div id={id+"-management"} className="grid gap-2 py-2">
          <p id={id+"-last-seen"} className="text-zinc-400">Last connected {new Date(d.lastSeen).toLocaleString()}</p>
          <label id={id+"-rename"} className="grid gap-1">{peerRole} name<input id={id+"-name-input"} className={field} maxLength={40} defaultValue={d.name}
            onBlur={e => { if (e.target.value.trim()) update({name:e.target.value.trim()}); }}/></label>
          <div id={id+"-actions"} className="flex flex-wrap gap-1">
            <Button id={id+"-connect"} size="xs" disabled={offline && !controller && !d.paused}
              title={offline && !controller ? "Reconnect from the Controller." : undefined} onClick={() => attempt(() => offline ? reconnect(d) : disconnect(d))}>
              {offline ? controller ? "Reconnect" : d.paused ? "Allow reconnection" : "Waiting for Controller" : "Disconnect"}
            </Button>
            <Button id={id+"-revoke"} size="xs" variant="ghost" onClick={() => setConfirm(!confirm)}>Revoke access</Button>
          </div>
          {confirm && <div id={id+"-confirm"} className="grid gap-1">
            <p id={id+"-confirm-hint"}>Forget this computer and stop its jobs? Pair again to restore access. Delivered files stay in place.</p>
            <Button id={id+"-forget"} size="sm" variant="destructive" onClick={() => attempt(() => disconnect(d,true))}>Revoke and forget</Button>
          </div>}
        </div>
      </details>
    </div>
  </section>;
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
    {working && total > 0 && <progress id={id+"-progress"} className="h-1 w-full" value={i.progress} max={total}/>}
    {i.error && <p id={id+"-error"} role="alert" className="break-all text-red-400">{i.error}</p>}
    {i.incoming && <details id={id+"-review"} open={i.state === "approval" || undefined}>
      <summary id={id+"-review-label"} className="cursor-pointer">{i.prompt ? "Review job" : "Review files"}</summary>
      {i.prompt && <p id={id+"-prompt"} className="max-h-40 overflow-auto whitespace-pre-wrap break-words py-1">{i.prompt}</p>}
      {!!i.files.length && <FileList files={i.files}/>}
      {i.path && <p id={id+"-path"} className="break-all py-1 text-zinc-400">{i.path}</p>}
      {i.text && <p id={id+"-text"} className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{i.text}</p>}
      {!!i.result?.conflicts.length && <p id={id+"-conflicts"}>Incoming versions used in the working copy for {i.result.conflicts.join(", ")}. Host originals were preserved.</p>}
    </details>}
    <div id={id+"-transfer-actions"} className="flex flex-wrap gap-1 empty:hidden">
      {i.state === "approval" && <>
        <Button id={id+"-allow"} size="xs" variant="primary" onClick={() => void exchange.approve(i,i.responses)}>
          {i.responses ? "Allow and return text" : "Allow once"}
        </Button>
        {i.responses && <Button id={id+"-only"} size="xs" onClick={() => void exchange.approve(i,false)}>Receipt only</Button>}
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
    {d && !!review.length && <RemoteSendReview device={d} paths={review} project={i.result?.workspace} close={() => setReview([])}/>}
  </div>;
}

export function ComputersView({relay,mobilePairing}:{relay?:ReturnType<typeof relayClient>; mobilePairing:boolean}) {
  useComputers(s => s.version);
  const [code,setCode] = useState("");
  const [adding, setAdding] = useState(false);
  const [agent, setAgent] = useState(false);
  const state = relay?.state;
  const active = exchange.devices.length;
  const client = joining?.relay.state;
  const pairing = !!state?.computerInvite || !!client;
  return <section id="connect-computers" className="grid min-w-0 gap-1 py-2">
    <div id="computer-heading" className="flex flex-wrap items-center justify-between gap-2 py-1">
      <h3 id="connect-computers-title" className="font-medium text-zinc-100">
        {active ? "Paired computers" : "Pair a computer"}
      </h3>
      {!!active && state?.ready && !pairing && <Button id="computer-add" size="xs" variant="ghost"
        aria-expanded={adding} onClick={() => setAdding(!adding)}>
        {!adding && <Plus size={14}/>}{adding ? "Cancel" : "Pair computer"}
      </Button>}
    </div>
    {!state?.ready && <p id="computer-offline" className="pb-2 text-zinc-400">
      Connect to the relay to use paired computers.
    </p>}
    {relay && state?.ready && (!active || adding || pairing) && <div id="computer-pairing" className="grid min-w-0 gap-3 pb-3">
      {!pairing && <>
        <p id="computer-roles" className="text-zinc-400">Pair once. These computers reconnect automatically while the relay is running.</p>
        <div id="computer-roles-choice" role="group" aria-label="Role of this computer" className="grid grid-cols-2 gap-1 rounded-md bg-zinc-900 p-1">
          {["Controller", "Agent"].map((name, index) => <button id={"computer-role-"+index} key={name}
            type="button" aria-pressed={agent === !!index} onClick={() => setAgent(!!index)}
            className={cn("min-h-7 rounded px-1 font-medium", agent === !!index
              ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200")}>{name}</button>)}
        </div>
        {!agent ? <form id="computer-controller" className="grid min-w-0 gap-1" onSubmit={e => {
          e.preventDefault();
          if (mobilePairing || code.length !== 9) return;
          attempt(() => { joinComputer(code); setCode(""); setAdding(false); });
        }}>
          <label id="computer-code-label" htmlFor="computer-code" className="font-medium">
            Send chats from here
            <span id="computer-controller-purpose" className="mt-1 block font-normal text-zinc-400">Choose Agent on the other computer and enter its code here.</span>
          </label>
          <div id="computer-controller-actions" className="flex flex-wrap gap-1">
            <input id="computer-code" className={cn(field,"w-28 flex-auto px-2 font-mono")} inputMode="numeric" placeholder="Code from Agent"
              aria-label="Nine-digit code from Agent" disabled={mobilePairing} value={code} autoComplete="off"
              onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 9))}/>
            <Button id="computer-join" variant="primary" size="sm" type="submit" disabled={mobilePairing || code.length !== 9}>Pair Agent</Button>
          </div>
        </form> : <div id="computer-agent" className="grid min-w-0 gap-1">
          <p id="computer-agent-label" className="font-medium">
            Run chats here
            <span id="computer-agent-purpose" className="mt-1 block font-normal text-zinc-400">Enter the code on the Controller.</span>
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
          <strong id="computer-offer-code" className="select-text font-mono text-base tracking-wider">{state.offer.code}</strong>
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
    {exchange.devices.map(d => <ComputerPermissions key={d.id} device={d}/>)}
    {!!exchange.history.length && <details id="computer-history" open className="min-w-0 divide-y divide-zinc-800 border-t border-zinc-800">
      <summary id="computer-history-toggle" className="cursor-pointer rounded py-2 hover:bg-zinc-800/50 focus-visible:outline-sky-500">
        <h4 id="computer-history-title" className="inline font-medium">Inbox and activity</h4>
      </summary>
      {exchange.history.map(i => <TransferStatus key={i.peer+i.id} item={i}/>)}
    </details>}
  </section>;
}
