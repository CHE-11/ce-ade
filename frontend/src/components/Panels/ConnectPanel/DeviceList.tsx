import { useEffect, useRef, useState } from "react";
import { Bell, Check, Ellipsis, Pencil, Smartphone, Unplug, X } from "lucide-react";
import type { Phone } from "../../../../../companion/src/lib/relay";
import { Button } from "../../Button";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ContextMenu";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";
import { cn } from "@/lib/cn";

type Props = {
  phones: Phone[];
  connected: string[];
  notification?: { send: () => void; sending: boolean };
  rename: (key: string, name: string) => void;
  disconnect: (key: string) => void;
  revoke: (key?: string) => void;
  visible: boolean;
};

export function lastSeen(time: number) {
  const minutes = Math.floor((Date.now() - time) / 60000);
  if (!Number.isFinite(minutes)) return "Offline";
  if (minutes < 1) return "Last seen just now";
  const [amount, unit] = minutes < 60 ? [minutes, "minute"] as const :
    minutes < 1440 ? [Math.floor(minutes / 60), "hour"] as const : [Math.floor(minutes / 1440), "day"] as const;
  return "Last seen " + new Intl.RelativeTimeFormat(undefined, {numeric:"auto"}).format(-amount, unit);
}

export function DeviceList({phones, connected, notification, rename, disconnect, revoke, visible}: Props) {
  const [menu, setMenu] = useState<{phone?: Phone; x: number; y: number}>();
  const [confirm, setConfirm] = useState<Phone | "all">();
  const [editing, setEditing] = useState<{key: string; name: string}>();
  const [feedback, setFeedback] = useState("");
  const trigger = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!visible) { setMenu(undefined); setConfirm(undefined); return; }
    const timer = setInterval(() => tick(n => n + 1), 60000);
    return () => clearInterval(timer);
  }, [visible]);
  const online = (p: Phone) => connected.includes(p.key);
  const onlineCount = phones.filter(online).length;
  const rows = [...phones].sort((a,b) => Number(online(b)) - Number(online(a)) || b.lastSeen - a.lastSeen);
  const current = menu?.phone;
  function restore() {
    const id = trigger.current?.id;
    requestAnimationFrame(() => ((id && document.getElementById(id)) || heading.current)?.focus());
  }
  function actions(phone?: Phone) {
    const id = phone ? "connect-device-actions-" + phones.indexOf(phone) : "connect-manage";
    const title = phone ? "Actions for " + phone.name : "Manage devices";
    return <Button id={id} variant="ghost" size="xs" className="size-7 shrink-0 p-0" aria-haspopup="menu"
      title={title} aria-label={title} aria-expanded={!!menu && current === phone} onClick={event => {
        trigger.current = event.currentTarget;
        const {left, bottom} = event.currentTarget.getBoundingClientRect();
        setMenu({phone, x:left, y:bottom});
        setFeedback("");
      }}><Ellipsis size={16}/></Button>;
  }
  return <>
    <div id="connect-device-heading" className="flex items-center gap-1">
      <h3 id="connect-devices" ref={heading} tabIndex={-1} className="mr-auto font-medium">Devices</h3>
      {!!phones.length && <>
        <span id="connect-device-count" className="tabular-nums text-zinc-400" title="Connected devices">{onlineCount} of {phones.length}</span>
        {actions()}
      </>}
    </div>
    {rows.map(phone => {
      const id = "connect-device-" + phones.indexOf(phone);
      const exact = new Date(phone.lastSeen).toLocaleString();
      return <div id={id} key={phone.key} className="flex min-w-0 items-center gap-2 py-2">
        {editing?.key === phone.key ? <form id={id+"-rename"} className="flex min-w-0 flex-1 items-center gap-1" onSubmit={event => {
          event.preventDefault();
          if (!editing.name.trim()) return;
          try { rename(phone.key, editing.name.trim()); setEditing(undefined); restore(); }
          catch { setFeedback("Could not save the name. Check desktop storage."); }
        }} onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); setEditing(undefined); restore(); } }}>
          <input id={id+"-input"} autoFocus onFocus={e => e.target.select()} required maxLength={40} aria-label="Device name"
            className="h-7 min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-950 px-2" value={editing.name}
            onChange={e => setEditing({...editing, name:e.target.value})}/>
          <Button id={id+"-save"} type="submit" size="xs" disabled={!editing.name.trim()} title="Save name" aria-label="Save name"><Check size={14}/></Button>
          <Button id={id+"-cancel"} size="xs" variant="ghost" title="Cancel" aria-label="Cancel" onClick={() => { setEditing(undefined); restore(); }}><X size={14}/></Button>
        </form> : <>
          <Smartphone size={16} className="shrink-0 text-zinc-400"/>
          <div id={id+"-info"} className="min-w-0 flex-1">
            <div id={id+"-name"} className="truncate font-medium" title={phone.name}>{phone.name}</div>
            <span id={id+"-state"} tabIndex={online(phone) ? undefined : 0} title={online(phone) ? undefined : exact}
              aria-label={online(phone) ? undefined : "Last seen " + exact}
              className={cn("block text-zinc-400", online(phone) && "text-emerald-400")}>
              {online(phone) ? "Connected" : lastSeen(phone.lastSeen)}
            </span>
          </div>
          {actions(phone)}
        </>}
      </div>;
    })}
    {feedback && <p id="connect-device-feedback" role="status">{feedback}</p>}
    {visible && menu && <ContextMenu id="connect-device-menu" x={menu.x} y={menu.y} label="Device actions"
      scrollParentId="connect-panel" onClose={() => { setMenu(undefined); restore(); }}>
      {!current && notification && <>
        <ContextMenuItem id="connect-test-notification" icon={<Bell/>} label={notification.sending ? "Sending…" : "Test alert"}
          title={onlineCount ? "Send to all connected devices" : "Connect a device to test alerts"}
          disabled={!onlineCount || notification.sending} onClick={() => {
            setMenu(undefined);
            restore();
            notification.send();
          }}/>
        <ContextMenuSeparator id="connect-alert-divider"/>
      </>}
      {current && <>
        <ContextMenuItem id="connect-rename" label="Rename" icon={<Pencil/>} onClick={() => { setEditing(current); setMenu(undefined); }}/>
        {online(current) && <ContextMenuItem id="connect-disconnect" label="Disconnect (keep paired)" icon={<Unplug/>} onClick={() => {
          setMenu(undefined);
          try { disconnect(current.key); } catch { setFeedback("Could not disconnect. Check the relay."); }
          restore();
        }}/>}
        <ContextMenuSeparator id="connect-menu-divider"/>
      </>}
      <ContextMenuItem id={current ? "connect-revoke" : "connect-revoke-all"} label={current ? "Revoke access…" : "Revoke all devices…"}
        labelClassName="text-red-400" onClick={() => { setConfirm(current ?? "all"); setMenu(undefined); }}/>
    </ContextMenu>}
    {visible && confirm && <ActionConfirmDialog id="connect-confirm" open confirmTone="destructive"
      title={confirm === "all" ? "Revoke all devices?" : "Revoke access for " + confirm.name + "?"}
      copy={confirm === "all" ? "Every device will need to pair again." : "This device will need to pair again."}
      confirmLabel={confirm === "all" ? "Revoke all" : "Revoke access"}
      onClose={() => { setConfirm(undefined); restore(); }} onConfirm={() => {
        try { revoke(confirm === "all" ? undefined : confirm.key); setEditing(undefined); }
        catch { setFeedback("Could not revoke access. Check desktop storage and retry."); }
        setConfirm(undefined); restore();
      }}/>}
  </>;
}
