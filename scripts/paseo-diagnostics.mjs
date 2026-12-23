import { chatRouter } from "./paseo-chat.mjs";
import { probeProvider } from "./paseo-bridge.mjs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { once } from "node:events";
import { localClient, discoverCodex } from "./paseo-bridge.mjs";
import { daemonSession } from "./paseo-daemon.mjs";
import { serveDaemon } from "./paseo-control.mjs";

const managed = process.argv[2] === "--managed";
const project = managed && process.argv[3];
const publish = value => process.stdout.write(JSON.stringify(value)+"\n");

const cli = process.env.CE_ADE_PASEO_CLI;
const password = randomBytes(32).toString("hex");
const env = {...process.env};
for (const key of Object.keys(env)) {
  if (/^(PASEO_|CE_ADE_|NODE_OPTIONS|NODE_PATH)/i.test(key)) delete env[key];
}
env.PASEO_PASSWORD = password;
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 150000);
process.stdin.on("end", () => controller.abort()).resume();
process.stdout.on("error",()=>controller.abort());

function command(args, stopping = false) {
  const shim = process.platform === "win32" && /\.(cmd|bat)$/i.test(cli);
  if (shim && /["%!^&|<>\r\n]/.test(cli)) throw Error("Unsafe shim path");
  const argv = ["daemon", ...args, "--home", ".", "--json"];
  const child = spawn(shim ? "cmd.exe" : cli,
    shim ? ["/d", "/s", "/c", '""' + cli + '" ' + argv.join(" ") + '"'] : argv,
    {env, windowsVerbatimArguments:shim, windowsHide:true, stdio:["ignore","pipe","ignore"]});
  let data = "";
  child.stdout.on("data", chunk => { if (data.length < 1048576) data += chunk; });
  const limit = setTimeout(() => child.kill(), stopping ? 20000 : 120000);
  return once(child,"close").then(([code]) => {
    if (code !== 0) throw Error("CLI failed");
    return data;
  }).finally(() => clearTimeout(limit));
}

let phase = "configuration";
let started = false;
let owner;
let session;
let output;
try {
  if (!cli || !isAbsolute(cli) || typeof WebSocket === "undefined") throw Error("Missing prerequisites");
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = "127.0.0.1:" + server.address().port;
  server.close();
  await once(server,"close");
  writeFileSync("config.json", JSON.stringify({
    version:1, daemon:{listen:endpoint, relay:{enabled:false}},
    ...(project && {agents:{providers:{codex:probeProvider(project)}}}),
    features:{dictation:{enabled:false}},
  }), {flag:project ? "w" : "wx"});
  phase = "startup";
  controller.signal.throwIfAborted();
  await command(["start"]);
  started = true;
  phase = "identity";
  const status = JSON.parse(await command(["status"]));
  if (realpathSync(status.home) !== realpathSync(resolve(".")) || status.desktopManaged ||
      !status.pid || status.configuredListen !== endpoint) throw Error("Unexpected daemon");
  owner = status;
  controller.signal.throwIfAborted();
  session = daemonSession({expectedServerId:status.serverId,connect:async()=>{
    const current = managed ? await ownedStatus() : status;
    return {client:localClient(current,endpoint,password),serverId:current.serverId};
  }});
  phase = "connection";
  const abort = new Promise((_,reject) => {
    controller.signal.addEventListener("abort",()=>reject(Error("Cancelled")),{once:true});
  });
  controller.signal.throwIfAborted();
  const client = await Promise.race([session.acquire(), abort]);
  phase = "discovery";
  const catalog = await Promise.race([discoverCodex(client,process.cwd()),abort]);
  output = {version:status.daemonVersion, models:catalog.models, modes:catalog.modes};
  if (managed) {
    clearTimeout(timeout);
    publish(output);
    await serveDaemon(session,process.stdin,publish,controller.signal,2000,
      project ? chatRouter(session,project,status.serverId,catalog,publish) : undefined);
    output = {state:"stopped"};
  }
} catch {
  output = {failure:phase};
} finally {
  clearTimeout(timeout);
  if (session) await session.stop();
  if (started) {
    try {
      await ownedStatus();
      const stopped = JSON.parse(await command(["stop"],true));
      if (stopped.action !== "stopped") throw Error("Shutdown not confirmed");
    } catch { output = {failure:"shutdown"}; }
  }
  process.stdout.write(JSON.stringify(output),()=>process.exit(0));
}

async function ownedStatus() {
  const current = JSON.parse(await command(["status"],true));
  if (!owner?.serverId || current.serverId !== owner.serverId || current.pid !== owner.pid ||
      current.listen !== owner.listen || current.desktopManaged ||
      realpathSync(current.home) !== realpathSync(resolve("."))) throw Error("Daemon ownership changed");
  return current;
}
