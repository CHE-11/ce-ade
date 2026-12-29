import { useId, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Monitor } from "lucide-react";
import type { relayClient } from "../../../../../companion/src/lib/relay";
import { computerFiles, revealInExplorer } from "@/lib/git-client";
import { filePath } from "@/lib/paths";
import { actions, maxFiles, maxMiB, permits, presets, denied, sizeOf, type Action, type Rule } from "@/lib/remote/protocol";
import type { Device, Item } from "@/lib/remote/exchange";
import { cancelPairing, connectionLabel, disconnect, exchange, joinComputer, joining, reconnect, useComputers } from "@/lib/stores/remote-computers";
import { showToast } from "@/lib/stores/toasts";
import { Button } from "../../Button";
import { bytes, pickFiles } from "@/lib/remote/file-picker";
import { FileList, RemoteSendReview } from "../../Agent/RemoteSendReview";

const labels: Record<Action,string> = {
  sendPrompt: "Send prompts", receivePrompt: "Receive prompts",
  sendFiles: "Send files", receiveFiles: "Receive files",
  sendResponse: "Send agent text", receiveResponse: "Receive agent text",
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
  const preset = Object.keys(presets).find(name => actions.every(a => d.rules[a] === (presets[name][a] ?? "deny")));
  return <details id={"computer-"+d.id} className="min-w-0 border-t border-zinc-800 py-2">
    <summary className="cursor-pointer rounded focus-visible:outline-sky-500">
      <span className="font-medium">{d.name}</span> · {connectionLabel(d)}
      <span className="block text-zinc-400">{actions.filter(a => permits(d.rules,a)).map(a => labels[a]).join(", ") || "No permissions"}</span>
    </summary>
    <div className="mt-2 grid gap-2">
      <p className="text-zinc-400">Last connected {new Date(d.lastSeen).toLocaleString()}</p>
      <label className="grid gap-1">Computer name<input className={field} maxLength={40} defaultValue={d.name}
        onBlur={e => { if (e.target.value.trim()) update({name:e.target.value.trim()}); }}/></label>
      <div className="flex flex-wrap gap-1">
        <Button id={id+"-connect"} size="xs" disabled={offline && !d.owner && !d.paused}
          title={offline && !d.owner ? "Reconnect from the computer that entered the pairing code." : undefined} onClick={() => attempt(() => offline ? reconnect(d) : disconnect(d))}>
          {offline ? d.owner ? "Reconnect" : d.paused ? "Allow reconnection" : "Waiting for peer" : "Disconnect"}
        </Button>
        <Button id={id+"-revoke"} size="xs" variant="ghost" onClick={() => setConfirm(!confirm)}>Revoke access</Button>
      </div>
      {confirm && <div className="grid gap-1">
        <p>Forget this computer and stop its jobs? Pair again to restore access. Delivered files stay in place.</p>
        <Button id={id+"-forget"} size="sm" variant="destructive" onClick={() => attempt(() => disconnect(d,true))}>Revoke and forget</Button>
      </div>}
      <p className="text-zinc-400">Permission changes apply immediately and cancel active work for this computer.</p>
      <label className="flex items-center justify-between gap-2">Preset
        <select className={field} value={preset ?? "Custom"} onChange={e => update({rules:{ ...denied, ...presets[e.target.value] }})}>
          <option disabled>Custom</option>{Object.keys(presets).map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      {actions.map(a => <label key={a} className="flex items-center justify-between gap-2">{labels[a]}
        <select className={field} value={d.rules[a]} onChange={e => update({ rules: { ...d.rules, [a]:e.target.value as Rule } })}>
          <option value="deny">Deny</option><option value="ask">Ask every time</option><option value="allow">Allow</option>
        </select>
      </label>)}
      {permits(d.rules,"sendResponse") && <p className="text-amber-400">Agent text may include content from files it reads, even when sending files is denied.</p>}
      {(permits(d.rules,"receiveFiles") || permits(d.rules,"receivePrompt")) && <>
        <p className="mt-1 font-medium">Inbox and job storage</p>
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
      {permits(d.rules,"receivePrompt") && <>
        <label className="mt-1 grid gap-1">Run incoming prompts with
          <select className={field} value={d.provider} onChange={e => update({provider:e.target.value as Device["provider"],edit:false})}>
            <option value="">Disabled</option><option value="codex">Codex · Read only</option>
            <option value="claude">Claude</option>
          </select>
        </label>
        {d.provider === "claude" && <label><input type="checkbox" checked={d.edit} onChange={e => update({edit:e.target.checked})}/> Allow edits to the working copy within local limits</label>}
        <p className="break-all text-zinc-400">{d.project ? "Use a filtered copy of " + d.project : "Use a standalone workspace for each job."}</p>
        <div className="flex flex-wrap gap-1">
          <Button id={id+"-project"} size="xs" onClick={() => chooseFolder("project")}>Approve project</Button>
          {d.project && <Button id={id+"-remove"} size="xs" onClick={() => update({project:null})}>Clear</Button>}
        </div>
      </>}
      {permits(d.rules,"sendFiles") && <div className="flex flex-wrap gap-1">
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
      {d && !!i.result?.changed.length && <Button id={id+"-return"} size="xs" disabled={!permits(d.rules,"sendFiles")}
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
    <h3 className="flex items-center gap-2 font-medium"><Monitor size={16}/>Computers{active ? " · " + active : ""}</h3>
    {!active && <p className="text-zinc-400">{state?.ready ? "Pairing grants no access. Set permissions on each computer." : "Start the relay to pair computers and exchange files."}</p>}
    {relay && state?.ready && <>
      {!state.computerInvite && !joining && <>
        <Button id="computer-invite" size="sm" disabled={mobilePairing} onClick={() => attempt(() => relay.invite(true))}>Pair computer</Button>
        <form className="flex flex-wrap gap-1" onSubmit={e => { e.preventDefault(); attempt(() => joinComputer(code.trim())); }}>
          <input className={field+" w-24 flex-1"} inputMode="numeric" placeholder="Pairing code" aria-label="Computer pairing code" value={code}
            maxLength={9} onChange={e => setCode(e.target.value)}/>
          <Button id="computer-join" size="sm" type="submit" disabled={mobilePairing || code.length !== 9}>Connect to computer</Button>
        </form>
      </>}
      {state.computerInvite && <>
        {state.offer && <p>Enter <strong className="select-text font-mono tracking-wider">{state.offer.code}</strong> on the other computer within five minutes.</p>}
        {state.match && <>
          <p>Only approve <bdi>{state.name}</bdi> if both computers show <strong className="font-mono">{state.match}</strong>.</p>
          <Button id="computer-approve" size="sm" variant="primary" onClick={() => attempt(() => relay.approve(state.match,true))}>Codes match · Pair</Button>
        </>}
        <Button id="computer-reject" size="xs" onClick={() => relay.cancelInvite()}>Cancel pairing</Button>
      </>}
      {client && <>
        <p role="status">{client.match ? "Compare with the other computer · " + client.match : client.status}</p>
        <Button id="computer-join-cancel" size="xs" onClick={cancelPairing}>Cancel</Button>
      </>}
    </>}
    {exchange.devices.map(d => <ComputerPermissions key={d.id} device={d}/>)}
    {!!exchange.history.length && <div className="grid min-w-0 divide-y divide-zinc-800 border-t border-zinc-800">
      <h4 className="py-2 font-medium">Inbox and activity</h4>
      {exchange.history.map(i => <TransferStatus key={i.peer+i.id} item={i}/>)}
    </div>}
  </section>;
}
