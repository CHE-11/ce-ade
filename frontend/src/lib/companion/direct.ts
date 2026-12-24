import type { DesktopClient, Feed } from "../../../../companion/src/lib/hosted";
import { directPoll, directSend } from "../git-client";

export function desktopDirect(run: string): DesktopClient {
  const receipts = new Map<string, string>();
  return {
    publish(peer, thread, chat) {
      return directSend(run, peer.session, { type: "snapshot", thread, chat });
    },
    start(events) {
      let stopped = false;
      let peers: Feed["peers"] = [];
      let timer: ReturnType<typeof setTimeout>;
      let previous = "";
      const emit = (online: boolean) => events.state({
        online, kind: "desktop", me: "direct", threads: [], commands: [], peers,
      }, online ? "" : "Waiting for the local server…");
      async function poll() {
        try {
          const batch = await directPoll(run);
          if (stopped) return;
          peers = batch.peers;
          const key = JSON.stringify(peers);
          if (key !== previous) {
            previous = key;
            emit(true);
          }
          for (const { session, id, thread, value } of batch.commands) {
            const active = () => !stopped && peers.some(peer => peer.session === session);
            if (!active()) continue;
            let status = receipts.get(id);
            if (!status) {
              receipts.set(id, "uncertain");
              try {
                status = await events.command(thread, value, id, active) ? "submitted" : "rejected";
              } catch { status = "uncertain"; }
              receipts.set(id, status);
              if (receipts.size > 1024) receipts.delete(receipts.keys().next().value!);
            }
            if (active()) await directSend(run, session, { type: "ack", id, status });
          }
        } catch {
          if (!stopped) {
            previous = "";
            peers = [];
            emit(false);
          }
        } finally {
          if (!stopped) timer = setTimeout(poll, peers.length ? 250 : 1000);
        }
      }
      void poll();
      return () => { stopped = true; clearTimeout(timer); };
    },
  };
}
