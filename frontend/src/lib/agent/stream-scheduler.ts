import type { AgentEvent, AgentLog } from "../../../../types/agents";

type Entry = AgentEvent | AgentLog;

// Independent turns can progress at different rates. Keep each turn FIFO,
// rotating busy producers behind their peers after a bounded slice.
export function streamScheduler(publish: (events: AgentEvent[], logs: AgentLog[]) => void) {
  const queues = new Map<string, Entry[]>();
  const started = new Set<string>();
  let pending = 0;
  let frame: number | undefined;
  let fallback: number | undefined;
  let closed = false;

  function cancel() {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    if (fallback !== undefined) window.clearTimeout(fallback);
    frame = fallback = undefined;
  }

  function schedule() {
    if (!pending || frame !== undefined || closed) return;
    frame = window.requestAnimationFrame(tick);
    fallback = window.setTimeout(tick, 100);
  }

  function drain(limit: number, turnId?: string) {
    const events: AgentEvent[] = [];
    const logs: AgentLog[] = [];
    while (pending && limit > 0) {
      const id = turnId ?? queues.keys().next().value;
      if (id === undefined) break;
      const queue = queues.get(id);
      if (!queue) break;
      queues.delete(id);
      // With no peer to rotate to, take the remaining frame budget once.
      const count = Math.min(queue.length, limit, turnId === undefined && queues.size ? 64 : Infinity);
      for (let i = 0; i < count; i++) {
        const item = queue[i];
        if ("message" in item) events.push(item);
        else logs.push(item);
      }
      if (count < queue.length) queues.set(id, queue.slice(count));
      pending -= count;
      limit -= count;
      if (turnId !== undefined) break;
    }
    if (!pending) cancel();
    if (events.length || logs.length) publish(events, logs);
  }

  function tick() {
    cancel();
    drain(256);
    schedule();
  }

  return {
    push(item: Entry) {
      if (closed) return;
      const queue = queues.get(item.turnId) ?? [];
      queue.push(item);
      queues.set(item.turnId, queue);
      pending++;
      const update = "message" in item ? item.message.params?.update : undefined;
      const first = !started.has(item.turnId) &&
        (update?.sessionUpdate === "agent_message_chunk" || update?.sessionUpdate === "agent_message") &&
        [update.content].flat().some(part => part && typeof part === "object" &&
          "text" in part && typeof part.text === "string" && part.text.length > 0);
      if (first) {
        if (started.size >= 256) started.delete(started.values().next().value!);
        started.add(item.turnId);
      }
      if (first || ("message" in item && item.message.method === "session/request_permission")) {
        drain(Infinity, item.turnId);
      } else if (pending >= 512) {
        drain(256);
      }
      schedule();
    },
    flush(turnId: string) { drain(Infinity, turnId); },
    dispose() {
      closed = true;
      cancel();
      drain(Infinity);
    },
  };
}
