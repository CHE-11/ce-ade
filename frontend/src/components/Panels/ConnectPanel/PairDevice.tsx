import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, RefreshCw, X } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { relayClient } from "../../../../../companion/src/lib/relay";
import { Button } from "../../Button";
import { qrPath, qrSize } from "./qr";

type Props = { relay: ReturnType<typeof relayClient>; access: string; approve: () => void; refresh: () => void; close: () => void };

export function PairDevice({relay, access, approve, refresh, close}: Props) {
  const {offer, match, name} = relay.state;
  const [feedback, setFeedback] = useState("");
  const section = useRef<HTMLElement>(null);
  const path = useMemo(() => offer && qrPath(offer.link), [offer?.link]);
  const seconds = offer ? Math.max(0, Math.ceil((offer.expires - Date.now()) / 1000)) : 0;
  useEffect(() => {
    section.current?.scrollIntoView({block:"nearest"});
    if (!match) section.current?.focus({preventScroll:true});
  }, [match, offer?.token]);

  if (match) return <section id="connect-approval" ref={section} className="grid gap-3 border-t border-zinc-800 py-3" role="alert">
    <strong id="connect-request" className="text-sm font-medium">Allow {name}?</strong>
    <p id="connect-match">Confirm this code matches the device.</p>
    <code id="connect-match-code" className="text-center text-lg tracking-widest">{match}</code>
    <p id="connect-approval-access">Access · {access}</p>
    <div id="connect-choices" className="flex flex-wrap gap-2">
      <Button id="connect-reject" size="sm" onClick={() => { relay.reject(); close(); }}>Reject</Button>
      <Button id="connect-approve" variant="primary" size="sm" onClick={approve}>Allow</Button>
    </div>
  </section>;

  return <section id="connect-offer" ref={section} tabIndex={-1} className="grid min-w-0 justify-items-center gap-2 border-t border-zinc-800 py-3 outline-none"
    onKeyDown={e => { if (e.key === "Escape") close(); }}>
    <div id="connect-pair-heading" className="flex w-full items-center justify-between font-medium">Pair a device
      <Button id="connect-hide" size="xs" variant="ghost" title="Hide invitation" aria-label="Hide invitation" onClick={close}><X size={14}/></Button>
    </div>
    {offer && seconds > 0 ? <>
      {path ? <svg id="connect-qr" role="img" aria-label="Pairing QR code" viewBox={`0 0 ${qrSize(offer.link)} ${qrSize(offer.link)}`}
        shapeRendering="crispEdges" className="w-full max-w-[245px] bg-white"><path id="connect-qr-modules" d={path} fill="black"/></svg>
        : <p id="connect-long">Address too long for QR. Use the manual code.</p>}
      <p id="connect-scan" className="text-center text-zinc-400">{path ? "Scan the QR code or enter" : "Enter"} this code in Companion.</p>
      <strong id="connect-code" className="flex select-all gap-2 font-mono text-lg tracking-wider">
        {offer.code.match(/.{3}/g)?.map((group, i) => <span id={"connect-code-"+i} key={i}>{group}</span>)}
      </strong>
      <span id="connect-expiry" className="tabular-nums text-zinc-400">Expires in {Math.floor(seconds/60)}:{String(seconds%60).padStart(2,"0")}</span>
      <Button id="connect-copy" size="sm" onClick={() => void writeText(offer.link).then(
        () => setFeedback("Link copied."), () => setFeedback("Copy failed. Use the code."))}><Copy size={14}/> Copy link</Button>
      {feedback && <p id="connect-copy-feedback" role="status">{feedback}</p>}
    </> : <p id="connect-expired" role="status">Invitation expired or unavailable.</p>}
    <Button id="connect-refresh" variant="ghost" size="sm" onClick={refresh}><RefreshCw size={14}/> Refresh</Button>
  </section>;
}
