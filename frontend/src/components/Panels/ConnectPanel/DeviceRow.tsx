import { useState } from "react";
import { Check, Monitor, MonitorSmartphone, Pencil, Trash2, X } from "lucide-react";
import type { ConnectAccess, ConnectDevice } from "../../../../../types/git";
import { changeConnect, useConnect } from "@/lib/stores/connect";
import { Button } from "../../Button";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";

export const levels: Record<ConnectAccess, { name: string; what: string }> = {
  chat: { name: "Chats", what: "Starts chats, answers them and reads files. Agents change their own worktrees only." },
  edit: { name: "Chats and edits", what: "Also edits, commits and syncs in those worktrees." },
  full: { name: "Full control", what: "Also changes the original folders, runs terminals and tasks, merges and publishes. It can do what you can do here." },
};

export function AccessSelect({ id, value, disabled, change }: {
  id: string; value: ConnectAccess; disabled?: boolean; change: (access: ConnectAccess) => void;
}) {
  return <select id={id} aria-label="Access" title={levels[value].what} disabled={disabled} value={value}
    className="h-7 min-w-0 shrink rounded border border-zinc-700 bg-zinc-900 px-1 text-xs text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500"
    onChange={event => change(event.target.value as ConnectAccess)}>
    {(Object.keys(levels) as ConnectAccess[]).map(level => <option id={id + "-" + level} key={level} value={level}>{levels[level].name}</option>)}
  </select>;
}

/** One paired device, on either side: a computer to open, or a device with access to this one. */
export function DeviceRow({ id, device }: { id: string; device: ConnectDevice }) {
  const [name, setName] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const agent = device.role === "agent";
  const Icon = agent ? Monitor : MonitorSmartphone;
  return <div id={id} className="grid min-w-0 gap-1">
    {name !== undefined ? <form id={id + "-rename"} className="flex min-w-0 items-center gap-1" onSubmit={event => {
      event.preventDefault();
      void changeConnect({ action: "update", device: device.id, name }).then(problem => { setError(problem); if (!problem) setName(undefined); });
    }} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setName(undefined); } }}>
      <input id={id + "-input"} autoFocus onFocus={event => event.target.select()} required maxLength={40} aria-label="Device name" value={name}
        className="h-7 min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 text-xs text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500"
        onChange={event => setName(event.target.value)}/>
      <Button id={id + "-save"} type="submit" size="xs" disabled={!name.trim()} title="Save name" aria-label="Save name"><Check id={id + "-save-icon"} size={13}/></Button>
      <Button id={id + "-cancel"} size="xs" variant="ghost" title="Cancel" aria-label="Cancel" onClick={() => setName(undefined)}><X id={id + "-cancel-icon"} size={13}/></Button>
    </form> : <div id={id + "-row"} className="flex min-w-0 items-center gap-2">
      <Icon id={id + "-icon"} size={15} className="shrink-0 text-zinc-400"/>
      <span id={id + "-name"} className="min-w-0 flex-1 truncate" title={device.name}>{device.name}
        {device.online && <span id={id + "-online"} className="ml-2 text-emerald-400">Connected</span>}
      </span>
      {agent ? <Button id={id + "-open"} size="xs" onClick={() => useConnect.setState({ remote: device.id })}>Open</Button> :
        <AccessSelect id={id + "-access"} value={device.access ?? "chat"}
          change={access => void changeConnect({ action: "update", device: device.id, access }).then(setError)}/>}
      <Button id={id + "-edit"} size="xs" variant="ghost" title="Rename" aria-label={"Rename " + device.name} onClick={() => setName(device.name)}><Pencil id={id + "-edit-icon"} size={13}/></Button>
      <Button id={id + "-forget"} size="xs" variant="ghost" title={agent ? "Forget" : "Remove access"}
        aria-label={(agent ? "Forget " : "Remove access for ") + device.name} onClick={() => setConfirm(true)}><Trash2 id={id + "-forget-icon"} size={13}/></Button>
    </div>}
    {error && <p id={id + "-error"} role="alert" className="text-red-400">{error}</p>}
    <ActionConfirmDialog id={id + "-confirm"} open={confirm} confirmTone="destructive"
      title={agent ? "Forget " + device.name + "?" : "Remove access for " + device.name + "?"}
      copy={agent ? "You have to pair again to control it. Its chats and files stay there." : "It disconnects now and has to pair again. Its chats and worktrees stay here."}
      confirmLabel={agent ? "Forget" : "Remove access"} onClose={() => setConfirm(false)}
      onConfirm={() => { setConfirm(false); void changeConnect({ action: "forget", device: device.id }).then(setError); }}/>
  </div>;
}
