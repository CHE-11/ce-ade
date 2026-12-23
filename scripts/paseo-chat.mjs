import { verifyAgent } from "./paseo-bridge.mjs";

// Fetch complete projected turns, preserving sequence IDs when the tail moves.
export async function timelineHistory(agent, limit) {
  let cursor, epoch, history = [];
  const seen = new Set();
  do {
    const page = await agent.timeline.refetch({direction:cursor ? "before" : "tail", cursor,
      limit:Math.min(100, limit - history.length), wholeTurns:true, projection:"projected"});
    if (page.agentId !== agent.id || page.gap || page.staleCursor ||
        (epoch !== undefined && epoch !== page.epoch)) throw Error("Timeline changed");
    epoch = page.epoch;
    const older = [];
    for (const {item,seqStart} of page.entries) {
      if (!["user_message","assistant_message","reasoning","tool_call"].includes(item.type)) continue;
      const key = epoch + "-" + seqStart;
      if (seen.has(key)) continue;
      seen.add(key);
      older.push({...item, timelineId:key});
    }
    history = older.concat(history);
    if (!page.hasOlder || !page.startCursor || cursor?.seq === page.startCursor.seq) break;
    cursor = page.startCursor;
  } while (history.length < limit);
  return history;
}

export function updateFor(item, tools) {
  if (item.type === "assistant_message" || item.type === "reasoning") {
    return {sessionUpdate:item.type === "reasoning" ? "agent_thought_chunk" : "agent_message_chunk",
      content:{type:"text", text:item.text}};
  }
  if (item.type === "tool_call") {
    const sessionUpdate = tools.has(item.callId) ? "tool_call_update" : "tool_call";
    tools.add(item.callId);
    return {sessionUpdate, toolCallId:item.callId, title:item.name, rawInput:item.detail,
      status:item.status === "running" ? "in_progress" : item.status};
  }
}

// The daemon owns the transport. Each invocation owns one subscription and never retries a send.
export function chatRouter(session, cwd, serverId, catalog, publish) {
  const jobs = new Map(), busy = new Set();
  return function route(frame) {
    const {job, op, agentId, model, prompt, limit} = frame;
    const emit = data => publish({job,...data});
    if (op === "models") {
      void session.acquire().then(client => client.providers.listModels("codex"))
        .then(page => emit({models:page.models.map(model => model.id)}))
        .catch(() => emit({status:"error"}));
      return;
    }
    if (op !== "start" && op !== "history") {
      jobs.get(job)?.(frame);
      return;
    }
    if (jobs.has(job)) return;
    let agent, subscription, submitted = false, stopped = false, turn, locked;
    const ready = Promise.withResolvers(), result = Promise.withResolvers();
    const tools = new Set(), pending = new Set();
    let failed = false;
    jobs.set(job, input => {
      if (input.op === "stop") {
        stopped = true;
        ready.resolve();
        result.resolve("cancelled");
      } else if (input.op === "saved") ready.resolve();
      else if (input.op === "answer" && pending.delete(input.id)) {
        agent.respondToPermission({requestId:input.id, response:{behavior:input.allow ? "allow" : "deny"}})
          .catch(() => result.resolve("error"));
      }
    });
    async function run() {
      const client = await session.acquire();
      const provider = model ? "codex/" + model.replace(/^codex\//,"") : catalog.provider;
      if (stopped) return "cancelled";
      agent = agentId ? client.agents.ref(agentId) : await client.agents.create({
        cwd, config:{provider, options:{approval_policy:"on-request"}}
      });
      const snapshot = (await agent.refresh())?.agent;
      verifyAgent(agent, snapshot, {id:agentId ?? agent.id, serverId, cwd,
        provider:agentId ? "codex/" + snapshot?.model : provider, scoped:true, approvalProbe:true});
      if (op === "history") {
        emit({history:await timelineHistory(agent,limit)});
        return "done";
      }
      if (busy.has(agent.id) || snapshot.activeTurn || snapshot.status === "running") throw Error();
      busy.add(agent.id);
      locked = agent.id;
      if (!agentId) {
        emit({created:agent.id});
        await ready.promise;
      }
      if (stopped) return "cancelled";
      if (agentId && model && provider !== "codex/" + snapshot.model) {
        await client.setModel(agent.id, provider.slice(6));
      }
      if (frame.thinking) await client.setThinking(agent.id, frame.thinking);
      if (stopped) return "cancelled";
      subscription = agent.timeline.subscribe(({agentId:id,event}) => {
        if (id !== agent.id || event.provider !== "codex" ||
            ["rewind","replacement","subscription_restored","error"].includes(event.type)) {
          failed = true;
          return result.resolve("error");
        }
        if (!submitted || stopped) return;
        if (event.type === "turn_started") {
          if (!event.turnId || turn) return result.resolve("error");
          turn = event.turnId;
        }
        if (!turn && event.type === "timeline" && event.item.type === "user_message") return;
        if (event.turnId && turn && event.turnId !== turn) return result.resolve("error");
        if (event.type === "turn_failed" || event.item?.type === "error") {
          if (JSON.stringify(event).includes("requires effective `:root` read access")) emit({failure:"root-required"});
          return result.resolve("error");
        }
        if (!turn) return;
        if (event.type === "turn_completed") result.resolve("done");
        if (event.type === "turn_canceled") result.resolve("cancelled");
        if (event.type === "timeline") {
          const update = updateFor(event.item, tools);
          if (update) emit({update});
        }
        if (event.type === "permission_requested") {
          pending.add(event.request.id);
          emit({permission:event.request});
        }
      });
      await subscription.ready;
      if (failed) return "error";
      if (stopped) return "cancelled";
      submitted = true;
      agent.send(prompt).catch(() => result.resolve("error"));
      const status = await result.promise;
      if (stopped || status === "error") await client.cancelAgent(agent.id);
      return status;
    }
    void run().catch(() => "error").then(async status => {
      try { await subscription?.release(); } catch { status = "error"; }
      if (locked) busy.delete(locked);
      jobs.delete(job);
      emit({status});
    });
  };
}
