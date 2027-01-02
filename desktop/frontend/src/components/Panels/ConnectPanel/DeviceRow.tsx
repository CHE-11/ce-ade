import { useState } from "react";
import { Check, Monitor, Smartphone, Pencil, Trash2, X } from "lucide-react";
import type { ConnectAccess, ConnectDevice } from "../../../../../types/git";
import { changeConnect, useConnect } from "@/lib/stores/connect";
import { Button } from "../../Button";
import { Combobox } from "../../Combobox";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";

export const levels: Record<ConnectAccess, { name: string; what: string }> = {
  phone: { name: "Phone · Chats only", what: "Send and receive chats, queue messages and answer requests, including commands that chats started here ask to run. No file browser, Git, terminals or tasks." },
  chat: { name: "Chats", what: "Starts chats, answers them and reads files. Agents change their own worktrees only." },
  edit: { name: "Chats and edits", what: "Also edits, commits and syncs in those worktrees." },
  full: { name: "Full control", what: "Also changes the original folders, runs terminals and tasks, merges and publishes. It can do what you can do here." },
};

export function AccessSelect({ id, value, disabled, change }: {
  id: string; value: ConnectAccess; disabled?: boolean; change: (access: ConnectAccess) => void;
}) {
  const phone = value === "phone";
  const field = "text-[12px] font-normal";
  return <div id={id + "-controls"} className="flex min-w-0 flex-wrap items-center gap-1">
    <Combobox id={id + "-type"} aria-label="Device type" title={phone ? levels.phone.what : "Desktop permissions"}
      className={field} disabled={disabled} value={phone ? "phone" : "desktop"}
      onValueChange={type => change(type === "phone" ? "phone" : "chat")}>
      <option id={id + "-type-phone"} value="phone">Phone</option>
      <option id={id + "-type-desktop"} value="desktop">Desktop</option>
    </Combobox>
    {!phone && <Combobox id={id} aria-label="Access" title={levels[value].what}
      className={field} disabled={disabled} value={value} onValueChange={access => change(access as ConnectAccess)}>
      {(["chat", "edit", "full"] as const).map(level => <option id={id + "-" + level} key={level} value={level}>{levels[level].name}</option>)}
    </Combobox>}
  </div>;
}

/** One paired device, on either side: a computer to open, or a device with access to this one. */
export function DeviceRow({ id, device }: { id: string; device: ConnectDevice }) {
  const [name, setName] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function setAccess(access: ConnectAccess) {
    setSaving(true);
    setError(await changeConnect({ action: "update", device: device.id, access }));
    setSaving(false);
  }
  const isHost = device.role === "host";
  const Icon = device.access === "phone" ? Smartphone : Monitor;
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
      {isHost && <Button id={id + "-open"} size="xs" onClick={() => useConnect.setState({ remote: device.id })}>Open</Button>}
      <Button id={id + "-edit"} size="xs" variant="ghost" title="Rename" aria-label={"Rename " + device.name} onClick={() => setName(device.name)}><Pencil id={id + "-edit-icon"} size={13}/></Button>
      <Button id={id + "-forget"} size="xs" variant="ghost" title={isHost ? "Forget" : "Remove access"}
        aria-label={(isHost ? "Forget " : "Remove access for ") + device.name} onClick={() => setConfirm(true)}><Trash2 id={id + "-forget-icon"} size={13}/></Button>
    </div>}
    {!isHost && <div id={id + "-permissions"} className="flex flex-wrap items-center gap-2 pl-[23px]">
      <AccessSelect id={id + "-access"} value={device.access ?? "phone"}
        disabled={saving} change={access => void setAccess(access)}/>
      {device.access === "phone" && <span id={id + "-scope"} className="text-zinc-400">Chats only</span>}
    </div>}
    {error && <p id={id + "-error"} role="alert" className="text-red-400">{error}</p>}
    <ActionConfirmDialog id={id + "-confirm"} open={confirm} confirmTone="destructive"
      title={isHost ? "Forget " + device.name + "?" : "Remove access for " + device.name + "?"}
      copy={isHost ? "You have to pair again to use this Host. Its chats and files stay there." : "It disconnects now and has to pair again. Its chats and worktrees stay here."}
      confirmLabel={isHost ? "Forget" : "Remove access"} onClose={() => setConfirm(false)}
      onConfirm={() => { setConfirm(false); void changeConnect({ action: "forget", device: device.id }).then(setError); }}/>
  </div>;
}
