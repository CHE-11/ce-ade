import { useEffect, useRef, useState } from "react";
import { Bell, X } from "lucide-react";
import type { Phone, relayClient } from "../../../../../companion/src/lib/relay";
import { Button } from "../../Button";

type Relay = ReturnType<typeof relayClient>;
const messages = {
  accepted: "Browser accepted the notification",
  blocked: "Enable notifications in Companion settings",
  unsupported: "Notifications unavailable in this browser",
  failed: "Failed. Check browser settings and retry",
  "no reply": "No reply. Reconnect Companion and retry",
};

export function NotificationTest({relay, phones}: {relay: Relay; phones: Phone[]}) {
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<Awaited<ReturnType<Relay["testNotifications"]>>>([]);
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  const recipients = useRef(new Set<string>());
  useEffect(() => () => { generation.current++; clearTimeout(timer.current); }, [relay]);
  const online = phones.filter(p => relay.state.connected.includes(p.key));
  const connected = relay.state.connected;
  useEffect(() => {
    for (const key of recipients.current) {
      if (!connected.includes(key)) recipients.current.delete(key);
    }
    setResults(previous => previous.some(r => !connected.includes(r.key))
      ? previous.filter(r => connected.includes(r.key)) : previous);
  }, [connected]);
  async function send() {
    if (sending) return;
    const ticket = ++generation.current;
    recipients.current = new Set(online.map(phone => phone.key));
    clearTimeout(timer.current);
    setResults([]);
    setError("");
    setSending(true);
    try {
      const replies = await relay.testNotifications();
      if (ticket !== generation.current) return;
      setResults(replies.filter(reply => recipients.current.has(reply.key)));
      timer.current = setTimeout(() => setResults(rows => rows.filter(r => r.status !== "accepted")), 5000);
    } catch {
      if (ticket === generation.current) setError("Could not send. Check the connection and retry.");
    } finally {
      if (ticket === generation.current) setSending(false);
    }
  }
  const visible = results.filter(r => online.some(p => p.key === r.key));
  return <>
    <Button id="connect-test-notification" size="sm" aria-label="Send test notification" title="Send to all connected devices"
      disabled={!online.length || sending} onClick={send}>
      <Bell size={14}/>{sending ? "Sending…" : "Test alert"}
    </Button>
    {!online.length && <p id="connect-notification-help" className="col-span-full text-zinc-400">Connect a device to test alerts.</p>}
    <div id="connect-notification-result" role="status" className="col-span-full flex gap-1 text-zinc-300 empty:hidden">
      {(!!visible.length || error) && <>
        <div id="connect-notification-lines" className="min-w-0 flex-1">{error}
          {visible.map(({key, status}, i) => <p id={"connect-reply-"+i} key={key} className={status === "accepted" ? "text-emerald-400" : "text-amber-400"}>
            {phones.find(p => p.key === key)?.name} · {messages[status]}
          </p>)}
        </div>
        <Button id="connect-dismiss-results" variant="ghost" size="xs" title="Dismiss results" aria-label="Dismiss results"
          onClick={() => { setResults([]); setError(""); }}><X size={14}/></Button>
      </>}
    </div>
  </>;
}
