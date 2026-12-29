import { useId, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Monitor } from "lucide-react";
import type { relayClient } from "../../../../../companion/src/lib/relay";
import { computerFiles, revealInExplorer } from "@/lib/git-client";
import { filePath } from "@/lib/paths";
import { denied, localRole, maxFiles, maxMiB, permits, roleActions, sizeOf, type Action, type Rule, type Rules } from "@/lib/remote/protocol";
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
  const chatStatus = controller
    ? permits(d, "sendPrompt") ? "Sending enabled" : "Sending off"
    : !permits(d, "receivePrompt") ? "Incoming chats off"
      : !d.inbox ? "Choose an inbox" : !d.provider ? "Choose a provider" : "Runs with " + (d.provider === "codex" ? "Codex" : "Claude");
  return <details id={"computer-"+d.id} className="min-w-0 border-t border-zinc-800 py-2">
    <summary id={id+"-summary"} className="cursor-pointer break-words rounded focus-visible:outline-sky-500">
      <bdi id={id+"-name"} className="font-medium">{d.name}</bdi> · {peerRole}
      <span id={id+"-connection"} className="text-zinc-400"> · {connectionLabel(d)}</span>
      <span id={id+"-status"} className="mt-0.5 block text-zinc-400">This computer is the {role} · {chatStatus}</span>
    </summary>
    <div id={id+"-settings"} className="mt-2 grid min-w-0 gap-2">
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
      <h4 id={id+"-permissions"} className="mt-1 font-medium">{role} permissions on this computer</h4>
      <p id={id+"-setup"} className="text-zinc-400">{controller
        ? "Choose This computer (local) to run your own agents without remote permissions. To use this Agent, enable Send chats here and Incoming chats on the Agent."
        : "Allow incoming chats, then choose an inbox and a provider here. The Controller sends chats to this computer."}</p>
      <p id={id+"-warning"} className="text-zinc-400">Changing permissions cancels active work for this pairing.</p>
      <label id={id+"-preset-label"} className="flex items-center justify-between gap-2">Preset
        <select id={id+"-preset"} className={field} value={preset ?? "Custom"} onChange={e => update({rules:{ ...denied, ...presets[e.target.value] }})}>
          <option id={id+"-custom"} disabled>Custom</option>
          {Object.keys(presets).map((name, index) => <option id={id+"-preset-"+index} key={name}>{name}</option>)}
        </select>
      </label>
      {actions.map(a => <label id={id+"-"+a+"-label"} key={a} className="flex items-center justify-between gap-2">{labels[a]}
        <select id={id+"-"+a} className={field} value={d.rules[a]} onChange={e => update({ rules: { ...d.rules, [a]:e.target.value as Rule } })}>
          <option id={id+"-"+a+"-deny"} value="deny">Deny</option>
          <option id={id+"-"+a+"-ask"} value="ask">Ask every time</option>
          <option id={id+"-"+a+"-allow"} value="allow">Allow</option>
        </select>
      </label>)}
      {permits(d, "sendResponse") && <p id={id+"-reply-hint"} className="text-amber-400">Replies may include file contents even when sending files is denied.</p>}
      {(permits(d, "receiveFiles") || permits(d, "receivePrompt")) && <>
        <p id={id+"-storage"} className="mt-1 font-medium">{controller ? "File inbox" : "Inbox and job storage"}</p>
        <p className="break-all text-zinc-400">{d.inbox || "Choose a folder outside your projects to receive requests."}</p>
        <Button id={id+"-inbox"} size="xs" onClick={() => chooseFolder("inbox")}>Choose inbox</Button>
        {(["limit","count"] as const).map(k => <label key={k} className="flex items-center justify-between gap-2">
          {k === "limit" ? "Maximum MiB" : "Maximum files"}
          <input type="number" className={field+" w-20"} defaultValue={d[k]} min={1} max={k === "limit" ? maxMiB : maxFiles}
            onBlur={e => {
              const n = Number(e.target.value);
              if (e.target.validity.valid && n > 0 && n !== d[k]) update({[k]:n});
              e.target.value = String(d[k]);
            }}/>
        </label>)}
      </>}
      {permits(d, "receivePrompt") && <>
        <label id={id+"-provider-label"} className="mt-1 grid gap-1">Run chats on this Agent with
          <select id={id+"-provider"} className={field} value={d.provider} onChange={e => update({provider:e.target.value as Device["provider"],edit:false})}>
            <option id={id+"-disabled"} value="">Disabled</option>
            <option id={id+"-codex"} value="codex">Codex · Read only</option>
            <option id={id+"-claude"} value="claude">Claude</option>
          </select>
        </label>
        {d.provider === "claude" && <label><input type="checkbox" checked={d.edit} onChange={e => update({edit:e.target.checked})}/> Allow edits to the working copy within local limits</label>}
        <p className="break-all text-zinc-400">{d.project ? "Use a filtered copy of " + d.project : "Use a standalone workspace for each job."}</p>
        <div className="flex flex-wrap gap-1">
          <Button id={id+"-project"} size="xs" onClick={() => chooseFolder("project")}>Approve project</Button>
          {d.project && <Button id={id+"-remove"} size="xs" onClick={() => update({project:null})}>Clear</Button>}
        </div>
      </>}
      {permits(d, "sendFiles") && <div id={id+"-send-files"} className="flex flex-wrap gap-1">
        {[false,true].map(folder => <Button id={id+"-pick-"+folder} key={String(folder)} size="xs" disabled={offline}
          onClick={() => attempt(async () => setPaths(await pickFiles(folder)))}>{folder ? "Send folder" : "Send files"}</Button>)}
      </div>}
      {!!paths.length && <RemoteSendReview device={d} paths={paths} close={() => setPaths([])}/>}
    </div>
  </details>;
}

export function TransferStatus({item:i}: {item:Item}) {
  const id = useId();
  const [review, setReview] = useState<string[]>([]);
  const d = exchange.device(i.peer);
  const total = sizeOf(i.files);
  const working = ["receiving","sending","waiting"].includes(i.state);
  return <div className="grid min-w-0 gap-1 py-1 text-xs">
    <p role="status" className="break-words text-zinc-400">{i.incoming ? "From" : "To"} {i.name} · {i.state === "accepted" ? "Submission received" : i.state}
      {!!i.files.length && " · " + i.files.length + " files · " + bytes(total)}</p>
    {working && total > 0 && <progress className="h-1 w-full" value={i.progress} max={total}/>}
    {i.error && <p role="alert" className="break-all text-red-400">{i.error}</p>}
    {i.incoming && <details open={i.state === "approval" || undefined}>
      <summary className="cursor-pointer">{i.prompt ? "Review job" : "Review files"}</summary>
      {i.prompt && <p className="max-h-40 overflow-auto whitespace-pre-wrap break-words py-1">{i.prompt}</p>}
      {!!i.files.length && <FileList files={i.files}/>}
      {i.path && <p className="break-all py-1 text-zinc-400">{i.path}</p>}
      {i.text && <p className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{i.text}</p>}
      {!!i.result?.conflicts.length && <p>Incoming versions used in the working copy for {i.result.conflicts.join(", ")}. Host originals were preserved.</p>}
    </details>}
    <div className="flex flex-wrap gap-1">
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
  const state = relay?.state;
  const active = exchange.devices.length;
  const client = joining?.relay.state;
  return <section id="connect-computers" className="grid min-w-0 gap-2 border-t border-zinc-800 py-3">
    <h3 id="connect-computers-title" className="flex items-center gap-2 font-medium">
      <Monitor size={16} className="shrink-0"/>Computers{active ? " · " + active : ""}
    </h3>
    {!state?.ready && <p id="computer-offline" className="text-zinc-400">
      Run agents locally anytime. To send chats from a Controller to an Agent, connect both computers to the relay.
    </p>}
    {relay && state?.ready && <>
      {!state.computerInvite && !client && <>
        <p id="computer-roles" className="text-zinc-400">Choose this computer’s role for each pairing. Set permissions on both computers after pairing.</p>
        <form id="computer-controller" className="grid min-w-0 gap-1" onSubmit={e => {
          e.preventDefault();
          if (mobilePairing || code.length !== 9) return;
          attempt(() => { joinComputer(code); setCode(""); });
        }}>
          <label id="computer-code-label" htmlFor="computer-code" className="font-medium">
            Controller <span id="computer-controller-purpose" className="font-normal text-zinc-400">· Run locally or send chats to an Agent</span>
          </label>
          <div id="computer-controller-actions" className="flex flex-wrap gap-1">
            <input id="computer-code" className={field+" w-28 flex-auto"} inputMode="numeric" placeholder="Code from Agent"
              aria-label="Nine-digit code from Agent" disabled={mobilePairing} value={code} autoComplete="off"
              onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 9))}/>
            <Button id="computer-join" size="sm" type="submit" disabled={mobilePairing || code.length !== 9}>Pair Agent</Button>
          </div>
        </form>
        <div id="computer-agent" className="grid min-w-0 gap-1">
          <p id="computer-agent-label" className="font-medium">
            Agent <span id="computer-agent-purpose" className="font-normal text-zinc-400">· Run agents here</span>
          </p>
          <Button id="computer-invite" size="sm" disabled={mobilePairing} onClick={() => attempt(() => relay.invite(true))}>
            Show code for Controller
          </Button>
        </div>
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
    </>}
    {exchange.devices.map(d => <ComputerPermissions key={d.id} device={d}/>)}
    {!!exchange.history.length && <div className="grid min-w-0 divide-y divide-zinc-800 border-t border-zinc-800">
      <h4 className="py-2 font-medium">Inbox and activity</h4>
      {exchange.history.map(i => <TransferStatus key={i.peer+i.id} item={i}/>)}
    </div>}
  </section>;
}
