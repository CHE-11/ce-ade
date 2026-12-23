import {openFileChannel} from "./paseo-file-channel.mjs";

// Consume Codex app-server messages on the launcher side. Only tool replies
// travel back to Codex. Host selection and permissions stay on a separate pipe.
export function restrictedTurn(channel, requestId, {beforeCall,afterCall,onDelta} = {}) {
  let closed = false, pending = false, started, acknowledged;
  const stop = () => {
    if (!closed) channel.close();
    closed = true;
  };
  function requireValid(ok) {
    if (!ok) throw Error("Invalid restricted turn");
  }
  const owns = p => started && acknowledged === started.turn.id &&
    p?.threadId === started.threadId && p.turnId === acknowledged;
  async function receive(message,send) {
    try {
      requireValid(!closed && message && typeof message === "object" && !Array.isArray(message));
      const {id,method,params} = message;
      if (method == null) {
        requireValid(id === requestId && id != null && !message.error);
        channel.tools.acknowledge(message.result.turn);
        acknowledged = message.result.turn.id;
      } else if (id != null) {
        requireValid(!pending && method === "item/tool/call" && owns(params));
        beforeCall?.(message);
        pending = true;
        const result = await channel.tools.handle(message);
        requireValid(!closed);
        afterCall?.(result);
        pending = false;
        send({id,result});
      } else if (method === "turn/started") {
        channel.tools.started(params);
        started = params;
      } else if (method === "item/agentMessage/delta") {
        requireValid(owns(params) && typeof params.itemId === "string" && params.itemId &&
          typeof params.delta === "string");
        const delta = {turnId:acknowledged,itemId:params.itemId,text:params.delta};
        await channel.delta?.(delta);
        requireValid(!closed);
        onDelta?.(delta);
      } else if (method === "turn/completed") {
        requireValid(!pending && started && acknowledged === started.turn.id);
        channel.finish(params);
        closed = true;
        return true;
      } else if (method === "error" || typeof method !== "string" || method.startsWith("turn/") &&
          !["turn/diff/updated","turn/plan/updated"].includes(method)) {
        throw Error("Restricted turn interrupted");
      }
      return false;
    } catch (error) {
      stop();
      throw error;
    }
  }
  // A provider can emit several text deltas in one stdout read. Preserve their
  // order while the native host acknowledges each one. Revocation bypasses
  // the queue so a pending edit cannot hold cancellation open.
  let tail = Promise.resolve(), queued = 0;
  return {receive(message,send) {
    if (closed || ++queued > 256 || message?.method === "error" ||
        (message?.method === "turn/completed" && message.params?.turn?.status !== "completed")) {
      stop();
      return Promise.reject(Error("Restricted turn interrupted"));
    }
    const delivery = tail.then(()=>receive(message,send)).finally(()=>{ queued--; });
    tail = delivery.catch(()=>{});
    return delivery;
  },close:stop};
}

export async function nativeRestrictedTurn(input,output,start,cwd,requestId,onDelta) {
  const channel = await openFileChannel(input,output,start,cwd);
  return restrictedTurn(channel,requestId,{onDelta});
}
