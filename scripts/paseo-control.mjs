import { createInterface } from "node:readline";

export async function serveDaemon(session, input, publish, signal, interval = 2000, chat) {
  const lines = createInterface({input,crlfDelay:Infinity});
  let closed = false;
  const heartbeat = () => {
    if (!closed && !signal.aborted) publish({state:session.status()});
  };
  let pending;
  const timer = setInterval(heartbeat,interval);
  const abort = () => lines.close();
  signal.addEventListener("abort",abort,{once:true});
  try {
    if (signal.aborted) return;
    heartbeat();
    for await (const line of lines) {
      if (signal.aborted) break;
      if (chat && line !== "reconnect") { chat(JSON.parse(line)); continue; }
      if (line !== "reconnect") throw Error("Invalid daemon command");
      if (pending) continue;
      pending = session.reconnect().catch(()=>{}).finally(()=>{
        pending = undefined;
        heartbeat();
      });
      heartbeat();
    }
  } finally {
    closed = true;
    clearInterval(timer);
    signal.removeEventListener("abort",abort);
    lines.close();
  }
}
