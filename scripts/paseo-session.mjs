// Worker-owned launchers use inherited IPC. The legacy socket pair is
// restricted to in-process tests with synthetic host data.
import {launcherAddress,privateChannel,startLauncher} from "./paseo-launcher-link.mjs";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {createConnection,createServer} from "node:net";
import {observeTurn} from "./paseo-bridge.mjs";
import {openFileChannel} from "./paseo-file-channel.mjs";
import {isolatedThreadEvidence} from "./paseo-profile-guard.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const unavailable = () => Error("Restricted provider session unavailable");
function check(ok) {
  if (!ok) throw unavailable();
}
function address(id) {
  check(process.platform === "win32" && uuid.test(id));
  return "\\\\.\\pipe\\ce-ade-paseo-" + id;
}

// Correlation IDs travel in the SDK message, never in profile configuration
// or the Codex prompt. This transport is limited to the isolated test profile.
export async function connectRestrictedLauncher(envelope,start,cwd,expectedText,owned=false) {
  check(typeof envelope === "string" && Object.values(isolatedThreadEvidence(start,cwd)).every(Boolean));
  const [prefix,id,request,...text] = envelope.split("\n");
  check(prefix === (owned ? "ce-ade-paseo-owned" : "ce-ade-paseo-v1") &&
    uuid.test(id) && uuid.test(request) && text.join("\n") === expectedText);
  const socket = owned ? privateChannel(process) : createConnection(address(id));
  socket.on("error",()=>socket.destroy());
  socket.setTimeout?.(150000,()=>socket.destroy());
  try {
    if (!owned) await once(socket,"connect");
    socket.write(JSON.stringify({request})+"\n");
    return await openFileChannel(socket,socket,start,cwd);
  } catch {
    socket.destroy();
    throw unavailable();
  }
}

// Reject oversize or unterminated frames before decoding. Never forward
// arbitrary provider bytes to the desktop's stdout protocol.
async function* frames(stream) {
  let parts = [], size = 0;
  for await (let chunk of stream) {
    if (!Buffer.isBuffer(chunk)) chunk = Buffer.from(chunk);
    while (chunk.length) {
      const newline = chunk.indexOf(10);
      const part = newline < 0 ? chunk : chunk.subarray(0,newline);
      size += part.length;
      check(size <= 1024*1024);
      parts.push(part);
      if (newline < 0) break;
      const value = JSON.parse(Buffer.concat(parts).toString("utf8"));
      check(value && typeof value === "object" && !Array.isArray(value));
      yield value;
      parts = [];
      size = 0;
      chunk = chunk.subarray(newline+1);
    }
  }
  check(!size);
}

const write = (stream,value) => stream.write(JSON.stringify(value)+"\n");
async function read(iterator) {
  const {done,value} = await iterator.next();
  check(!done);
  return value;
}

async function relay(socket,request,host,output,signal,started,owner,state) {
  const peer = frames(socket);
  const hello = await read(peer);
  check(hello.request === request && Object.keys(hello).length === 1);
  signal.throwIfAborted();
  const {session,turnId} = owner;
  write(socket,{session,turnId});
  let sequence = 0, finished = false, remaining = 4*1024*1024;
  const chunks = [];
  const calls = new Set();
  for await (const frame of peer) {
    await started;
    signal.throwIfAborted();
    check(!finished);
    if (frame.finished === true && Object.keys(frame).length === 1) {
      finished = true;
      continue;
    }
    check(state.active() && frame.session === session && frame.turnId === turnId);
    const delta = Object.hasOwn(frame,"delta");
    if (delta) {
      check(typeof frame.delta === "string" && frame.sequence === ++sequence && sequence <= 65536);
      const size = Buffer.byteLength(frame.delta);
      check(size <= 65536 && size <= remaining);
      remaining -= size;
      chunks.push(frame.delta);
    } else {
      check(typeof frame.callId === "string" && frame.callId && !calls.has(frame.callId) &&
        calls.size < 32 && typeof frame.tool === "string" && frame.arguments);
      calls.add(frame.callId);
    }
    state.pending = true;
    write(output,frame);
    const response = await read(host);
    state.pending = false;
    signal.throwIfAborted();
    check(state.active() && response.session === session && response.turnId === turnId &&
      (delta ? response.sequence === sequence : response.callId === frame.callId));
    write(socket,response);
  }
  check(finished);
  return chunks.join("");
}

// The SDK can emit a queued user item before turn_started. It may carry
// an ID, but only turn_started authorizes completion for that same ID.
export function restrictedTimeline(ownerId,expectedReply) {
  let turn,started = false,completed = false;
  const failures = new Set();
  const gaps = new Set(["error","rewind","replacement","subscription_restored","permission_requested",
    "turn_failed","turn_canceled"]);
  return {
    get turnId() { return started ? turn : undefined; },
    get failed() { return failures.size > 0; },
    observe({agentId,event,type} = {}) {
      if ((type !== undefined && type !== "agent_stream") || !ownerId || agentId !== ownerId ||
          event?.provider !== "codex" || typeof event.type !== "string") {
        failures.add("owner");
        return;
      }
      if (gaps.has(event.type)) failures.add(event.type);
      if (event.turnId != null) {
        if (typeof event.turnId !== "string" || !event.turnId || (turn && turn !== event.turnId))
          failures.add("turn");
        else turn = event.turnId;
      }
      if (event.type === "turn_started") {
        if (started || !event.turnId) failures.add("start");
        started = true;
      }
      if (event.type === "turn_completed") {
        if (!started || completed || !event.turnId) failures.add("completion");
        completed = true;
      }
    },
    report(reply) {
      if (!started || !completed) failures.add("incomplete");
      if (typeof reply !== "string" || !reply || (expectedReply != null && reply.trim() !== expectedReply)) failures.add("reply");
      return {completed:completed && !failures.size,failures:[...failures]};
    },
  };
}

// One ephemeral SDK agent, one submission. The caller owns the daemon and
// client. Lost delivery never causes an automatic second send.
export async function runRestrictedSession({client,serverId,cwd,provider,prompt,input,output,expectedReply,launcher,
  signal,timeoutMs = 120000}) {
  check(serverId && cwd && /^codex\/[^/\s]+$/.test(provider) && typeof prompt === "string" && prompt);
  check(launcher || (input !== process.stdin && output !== process.stdout));
  const id = randomUUID(), request = randomUUID();
  const controller = new AbortController();
  const stop = AbortSignal.any([controller.signal,AbortSignal.timeout(timeoutMs),...(signal ? [signal] : [])]);
  stop.throwIfAborted();
  const fail = () => controller.abort(unavailable());
  const interrupted = Promise.withResolvers();
  const interrupt = () => interrupted.reject(unavailable());
  stop.addEventListener("abort",interrupt,{once:true});
  const started = Promise.withResolvers(), finished = Promise.withResolvers();
  const host = frames(input);
  const sameDaemon = () => {
    try {
      return client.getConnectionState().status === "connected" &&
        client.agents.ref("ce-ade-health").address.serverId === serverId;
    } catch { return false; }
  };
  const detach = async handle=>{
    // A stale handle may still report the old server after reconnection.
    if (sameDaemon() && handle.address.serverId === serverId) await handle.detach();
  };
  let socket, agent, nativeOwner, verified = false, sdkComplete = false;
  const state = {pending:false,active:()=>!sdkComplete && sameDaemon()};
  const server = createServer({allowHalfOpen:!!launcher},transport=>{
    if (socket || stop.aborted) return transport.destroy();
    server.close();
    try {
      socket = launcher ? startLauncher(launcher,transport,stop,fail) : transport;
    } catch {
      transport.destroy();
      return fail();
    }
    const peer = socket;
    peer.on("error",fail);
    let ended = false;
    peer.on("close",()=>{ if (!ended) fail(); });
    relay(peer,request,host,output,stop,started.promise,nativeOwner,state).then(text=>{
      ended = true;
      finished.resolve(text);
    },fail);
  });
  server.on("error",fail);
  const bounded = promise => Promise.race([promise,interrupted.promise]);
  const cancel = () => {
    started.resolve();
    socket?.destroy();
    if (server.listening) server.close();
  };
  stop.addEventListener("abort",cancel,{once:true});
  input.once("end",fail);
  input.once("error",fail);
  output.once("error",fail);
  // No timeline events need arrive while the user considers a proposal.
  const monitor = setInterval(()=>{ if (!sameDaemon()) fail(); },250);
  try {
    nativeOwner = await bounded(read(host));
    check(Object.keys(nativeOwner).length === 2 && [nativeOwner.session,nativeOwner.turnId].every(
      id=>typeof id === "string" && id.trim() && id.length <= 256));
    stop.throwIfAborted();
    check(sameDaemon());
    server.listen({path:launcher ? launcherAddress(launcher.id) : address(id),signal:stop});
    await bounded(once(server,"listening"));
    const creating = client.agents.create({cwd,idempotencyKey:request,
      config:{provider,options:{approval_policy:"never"}}});
    try {
      agent = await bounded(creating);
    } catch (error) {
      // Creation may settle after local cancellation. No prompt was included.
      void creating.then(detach).catch(()=>{});
      throw error;
    }
    stop.throwIfAborted();
    check(sameDaemon());
    const owner = {id:agent.id,serverId,cwd,provider,scoped:true};
    const timeline = restrictedTimeline(owner.id,expectedReply);
    const observe = message=>{
      try {
        timeline.observe(message);
        if (timeline.failed || !sameDaemon()) return fail();
        if (timeline.turnId) started.resolve();
        if (message.event.type === "turn_completed") {
          if (state.pending) return fail();
          sdkComplete = true;
        }
      } catch { fail(); }
    };
    const envelope = [launcher ? "ce-ade-paseo-owned" : "ce-ade-paseo-v1",id,request,prompt].join("\n");
    const [reply,stream] = await bounded(Promise.all([
      observeTurn(agent,envelope,observe,{owner,timeoutMs,signal:stop,rejectReplay:true,
        beforeSend:()=>check(sameDaemon())}).then(reply=>{
          check(timeline.report(reply).completed);
          return reply;
        }),
      finished.promise,
    ]));
    check(!stop.aborted && sameDaemon() && stream === reply);
    verified = true;
    write(output,{finished:true});
    return {agentId:owner.id,turnId:timeline.turnId,reply};
  } catch {
    throw unavailable();
  } finally {
    clearInterval(monitor);
    stop.removeEventListener("abort",interrupt);
    if (!verified && !output.destroyed) write(output,{aborted:true});
    controller.abort();
    input.off("end",fail);
    input.off("error",fail);
    output.off("error",fail);
    input.destroy();
    if (agent) {
      let timer;
      try {
        await Promise.race([detach(agent),new Promise(resolve=>{timer=setTimeout(resolve,2000);})]);
      } catch {
        // The daemon may already be gone. Never replay a turn during disposal.
      } finally { clearTimeout(timer); }
    }
  }
}
