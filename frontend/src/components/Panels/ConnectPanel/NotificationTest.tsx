import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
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

export function useNotificationTest(relay: Relay | undefined, phones: Phone[]) {
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<Awaited<ReturnType<Relay["testNotifications"]>>>([]);
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  const recipients = useRef(new Set<string>());
  useEffect(() => {
    setSending(false);
    setError("");
    return () => { generation.current++; clearTimeout(timer.current); };
  }, [relay]);
  const connected = relay?.state.connected;
  const online = phones.filter(p => connected?.includes(p.key));
  useEffect(() => {
    for (const key of recipients.current) {
      if (!connected?.includes(key)) recipients.current.delete(key);
    }
    setResults(previous => previous.some(r => !connected?.includes(r.key))
      ? previous.filter(r => connected?.includes(r.key)) : previous);
  }, [connected]);
  async function send() {
    if (!relay || sending || !online.length) return;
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
  const feedback = (
    <div id="connect-notification-result" role="status" className="mt-2 flex gap-1 text-zinc-300 empty:hidden">
      {sending && "Sending test alert…"}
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
  );
  return { send, sending, feedback };
}
