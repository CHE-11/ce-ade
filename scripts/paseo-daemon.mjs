// One instance per trusted daemon profile. A connector must validate the
// loopback endpoint, version and profile before returning a client.
export function daemonSession({launch,connect,shutdown,timeoutMs=120000,expectedServerId,healthIntervalMs=5000}) {
  if (!!launch !== !!shutdown) throw Error("Incomplete daemon ownership");
  let state = "stopped", pending, closing, client, identity, controller;
  let owned = false, settling, monitor;
  function healthy() {
    try {
      return client?.getConnectionState().status === "connected" &&
        client.agents.ref("ce-ade-health").address.serverId === identity;
    } catch { return false; }
  }

  function checkHealth() {
    if (closing || pending || state !== "connected") return false;
    if (healthy()) return true;
    state = "unavailable";
    return false;
  }

  async function release() {
    clearInterval(monitor);
    const previous = client;
    client = undefined;
    if (!previous) return;
    let timer;
    try {
      await Promise.race([previous.close(),new Promise(resolve=>{
        timer = setTimeout(resolve,2000);
      })]);
    } catch {
      // A lost transport must not prevent shutdown of our own daemon.
    } finally { clearTimeout(timer); }
  }

  async function open(signal,reconnect) {
    try {
      signal.throwIfAborted();
      if (launch && !owned) {
        await launch(signal);
        owned = true;
      }
      signal.throwIfAborted();
      await release();
      for (let attempt=0; attempt < (reconnect ? 3 : 1); attempt++) {
        signal.throwIfAborted();
        const candidate = await connect(signal);
        client = candidate.client;
        signal.throwIfAborted();
        if (!candidate.serverId || (identity && identity !== candidate.serverId) ||
            (expectedServerId !== undefined && candidate.serverId !== expectedServerId))
          throw Error("Daemon identity changed");
        const interrupted = () => rejectConnect(Error("Connection cancelled"));
        let rejectConnect;
        const cancelled = new Promise((_,reject)=>{ rejectConnect = reject; });
        signal.addEventListener("abort",interrupted,{once:true});
        try {
          await Promise.race([client.connect(),cancelled]);
        } catch (error) {
          await release();
          if (!reconnect || attempt === 2) throw error;
          continue;
        } finally { signal.removeEventListener("abort",interrupted); }
        signal.throwIfAborted();
        if (client.agents.ref("ce-ade-health").address.serverId !== candidate.serverId)
          throw Error("Unexpected server");
        identity = candidate.serverId;
        if (!healthy()) throw Error("Daemon not connected");
        state = "connected";
        monitor = setInterval(()=>{
          if (!closing && !pending && state === "connected" && !checkHealth()) {
            void acquire(true).catch(()=>{});
          }
        },healthIntervalMs);
        monitor.unref();
        return client;
      }
    } catch {
      await release();
      throw Error("Paseo connection unavailable");
    }
  }

  function acquire(reconnect=false) {
    if (closing) return Promise.reject(Error("Paseo is stopping"));
    if (pending) return pending;
    if (!reconnect && checkHealth()) return Promise.resolve(client);
    if (identity) reconnect = true;
    state = reconnect ? "reconnecting" : "starting";
    controller = new AbortController();
    const signal = controller.signal;
    const timer = setTimeout(()=>controller.abort(),timeoutMs);
    const aborted = new Promise((_,reject)=>signal.addEventListener("abort",()=>{
      reject(Error("Paseo connection interrupted"));
    },{once:true}));
    const opening = open(signal,reconnect);
    // Keep a timed-out launch serialized until the launcher has settled.
    pending = Promise.race([opening,aborted]).catch(error=>{
      state = "unavailable";
      throw error;
    }).finally(()=>{
      clearTimeout(timer);
      if (!signal.aborted) pending = undefined;
    });
    const current = pending;
    settling = Promise.allSettled([opening,current]).then(()=>{
      if (pending === current) pending = undefined;
    });
    return pending;
  }

  function stop() {
    if (closing) return closing;
    controller?.abort();
    closing = (async()=>{
      await settling;
      await release();
      if (owned) await shutdown();
      owned = false;
      identity = undefined;
      state = "stopped";
    })().catch(()=>{
      state = "unavailable";
      throw Error("Paseo shutdown unconfirmed");
    }).finally(()=>{ closing = undefined; });
    return closing;
  }
  return {acquire,reconnect:()=>acquire(true),stop,status:()=>closing ? "stopping" : state};
}
