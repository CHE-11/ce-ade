// The launcher inherits a private IPC endpoint from the worker. Its stdin
// and stdout carry only the daemon's existing app-server protocol.
import {spawn} from "node:child_process";
import {Duplex} from "node:stream";
import {fileURLToPath} from "node:url";

export function launcherAddress(id) {
  if (process.platform !== "win32" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))
    throw Error("Invalid launcher address");
  return "\\\\.\\pipe\\ce-ade-paseo-provider-"+id;
}

export function privateChannel(endpoint) {
  if (!endpoint.connected || typeof endpoint.send !== "function")
    throw Error("Missing launcher IPC");
  let ended = false;
  const stream = new Duplex({
    allowHalfOpen:false,
    read(){},
    write(bytes,_,done) {
      endpoint.send(bytes,done);
    },
    final(done) {
      endpoint.send(null,done);
    },
    destroy(error,done) {
      endpoint.off("message",receive);
      if (endpoint.connected) endpoint.disconnect();
      done(error);
    },
  });
  function receive(bytes) {
    if (ended || (bytes !== null && (!Buffer.isBuffer(bytes) || bytes.length > 1024*1024+1)))
      return stream.destroy(Error("Invalid launcher frame"));
    ended = bytes === null;
    if (!stream.push(bytes) && !ended && stream.readableLength > 2*1024*1024)
      stream.destroy(Error("Launcher queue full"));
  }
  endpoint.on("message",receive);
  endpoint.once("disconnect",()=>{
    if (!ended) stream.destroy();
  });
  return stream;
}

// Only these two fixed modules may inherit a host channel. No path or
// argument supplied by the daemon or the timeline reaches spawn.
export function startLauncher(config,transport,signal,fail) {
  const fixture = config.kind === "offline";
  if (!fixture && config.kind !== "scripted") throw Error("Unknown launcher");
  const script = new URL(fixture ? "./paseo-file-channel-fixture.mjs" : "./paseo-file-launcher.mjs",import.meta.url);
  const args = fixture ? ["--launcher"] : [config.entry,config.cwd,config.log,"--native-files"];
  const child = spawn(process.execPath,[fileURLToPath(script),...args],{
    windowsHide:true,stdio:["pipe","pipe",fixture?"inherit":"ignore","ipc"],serialization:"advanced",
  });
  const peer = privateChannel(child);
  let forceExit;
  const stop = ()=>{
    transport.destroy();
    child.stdin.end();
    peer.destroy();
    // Let the launcher close its app-server stdin before terminating it.
    forceExit = setTimeout(()=>{
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },2000);
    forceExit.unref();
  };
  signal.addEventListener("abort",stop,{once:true});
  child.on("error",fail);
  child.stdin.on("error",fail);
  child.stdout.on("error",fail);
  transport.on("error",fail);
  transport.once("end",()=>{ if (!peer.readableEnded) fail(); });
  child.once("close",code=>{
    clearTimeout(forceExit);
    signal.removeEventListener("abort",stop);
    if (code !== 0) fail();
    transport.end();
  });
  transport.pipe(child.stdin);
  child.stdout.pipe(transport);
  return peer;
}
