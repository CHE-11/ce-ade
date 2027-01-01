import { useEffect, useMemo, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { ConnectAccess, ConnectView } from "../../../../../types/git";
import { changeConnect } from "@/lib/stores/connect";
import { Button } from "../../Button";
import { AccessSelect, levels } from "./DeviceRow";
import { qrPath, qrSize } from "./qr";

/** Someone typed the code. They are the right one if their screen shows the same letters. */
export function Request({ id, request, access = "chat" }: { id: string; request: NonNullable<ConnectView["request"]>; access?: ConnectAccess }) {
  const [error, setError] = useState("");
  const section = useRef<HTMLElement>(null);
  // Scrolling returns a promise in newer browsers. React would take it for a cleanup function.
  useEffect(() => { section.current?.scrollIntoView({ block: "nearest" }); }, []);
  return <section id={id} ref={section} role="alert" className="mb-3 grid gap-2 rounded-md border border-sky-500/50 p-3">
    <strong id={id + "-title"} className="text-[13px] font-medium text-zinc-100">Allow {request.name}?</strong>
    <p id={id + "-copy"}>Allow it only if it shows this code. {access === "phone" ? levels.phone.name : "Desktop · " + levels[access].name}</p>
    <code id={id + "-match"} className="text-center text-lg tracking-widest">{request.match}</code>
    {error && <p id={id + "-error"} className="text-red-400">{error}</p>}
    <div id={id + "-actions"} className="flex gap-2">
      <Button id={id + "-allow"} size="sm" variant="primary" onClick={() => void changeConnect({ action: "approve", match: request.match }).then(setError)}>Allow</Button>
      <Button id={id + "-decline"} size="sm" onClick={() => void changeConnect({ action: "cancelPairing" }).then(setError)}>Decline</Button>
    </div>
  </section>;
}

export function Invite({ id, invite, pair, busy }: {
  id: string; invite: NonNullable<ConnectView["invite"]>; pair: (access: ConnectAccess) => void; busy: boolean;
}) {
  const [copied, setCopied] = useState("Copy link");
  const [now, tick] = useState(Date.now);
  const phone = invite.access === "phone";
  const path = useMemo(() => phone && invite.link && qrPath(invite.link), [phone, invite.link]);
  useEffect(() => {
    setCopied("Copy link");
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [invite.link]);
  const seconds = Math.max(0, Math.ceil((invite.expires - now) / 1000));
  const size = path && qrSize(invite.link);
  return <div id={id} className="grid min-w-0 justify-items-center gap-2 rounded-md border border-zinc-800 p-3 text-center">
    <div id={id + "-access-row"} className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
      <label id={id + "-device-type-label"} htmlFor={id + "-access-type"}>Device type</label>
      <AccessSelect id={id + "-access"} value={invite.access} disabled={busy} change={pair}/>
    </div>
    <p id={id + "-access-hint"} className="w-full text-left text-zinc-400">{levels[invite.access].what}</p>
    {path && <svg id={id + "-qr"} role="img" aria-label="Pairing QR code" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges"
      className="w-full max-w-[245px] bg-white"><path id={id + "-qr-modules"} d={path} fill="black"/></svg>}
    <p id={id + "-how"} className="text-zinc-400">
      {path ? "Scan this with your phone, or enter the code on the other device." : "Enter this code on the other device."}
      {phone && !invite.link && " Add a Companion site in Connect settings to show a QR code."}
    </p>
    <strong id={id + "-code"} className="font-mono text-lg tracking-wider select-all">{invite.code.replace(/(...)(?=.)/g, "$1 ")}</strong>
    <span id={id + "-expiry"} className="tabular-nums text-zinc-400">Expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
    <div id={id + "-actions"} className="flex flex-wrap justify-center gap-2">
      {invite.link && <Button id={id + "-copy"} size="sm" title="Whoever opens the link gets access without another question"
        onClick={() => void writeText(invite.link).then(() => setCopied("Copied"), () => setCopied("Could not copy"))}><Copy id={id + "-copy-icon"} size={13}/>{copied}</Button>}
      <Button id={id + "-cancel"} size="sm" variant="ghost" onClick={() => void changeConnect({ action: "cancelPairing" })}>Cancel</Button>
    </div>
  </div>;
}
