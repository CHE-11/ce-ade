// Discovery by default. --chat sends two fixed prompts in an empty workspace.
import { resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { localClient, discoverCodex, observeTurn, verifyAgent, probeProvider, textConversation } from "./paseo-bridge.mjs";
import { approveProbe, cancelProbe, denyProbe, scopeEvidence } from "./paseo-probes.mjs";
import {fixtureEnv,fixtureModel,fixturePrompt,fileTurnEvidence} from "./paseo-file-probe.mjs";
import {runRestrictedSession} from "./paseo-session.mjs";

const modes = ["--scope","--cancel","--deny","--approve","--restart","--file-tools","--native-files"];
const flags = process.argv.slice(2);
if (flags.some(f=>![...modes,"--chat","--concurrent"].includes(f) && !f.startsWith("--codex-entry=")) ||
    flags.filter(f=>f.startsWith("--codex-entry=")).length > 1)
  throw Error("Unexpected probe argument");
const probes = flags.filter(flag => modes.includes(flag));
const native = probes.includes("--native-files");
const files = native || probes.includes("--file-tools");
if (native && (process.platform !== "win32" || process.stdin.isTTY || process.stdout.isTTY))
  throw Error("Native fixture requires the Windows test harness");
if (probes.length && (!process.argv.includes("--chat") || probes.length > 1)) {
  throw Error("Choose one probe at a time with --chat");
}

const entry = process.argv.find(arg=>arg.startsWith("--codex-entry="))?.slice("--codex-entry=".length);
if ((files || probes.includes("--scope")) && !entry) throw Error("Supply --codex-entry=<Codex CLI Node entry> for policy checks");
const base = "_reference_/paseo/paseo-testing";
mkdirSync(base, { recursive: true });
const home = mkdtempSync(base + "/probe-");
const launchLog = resolve(home,"profile-check.txt");
const concurrent = process.argv.includes("--concurrent");
if (concurrent && (!probes.includes("--deny") || process.platform !== "win32")) {
  throw Error("Concurrent testing requires --chat --deny on Windows");
}
const password = randomBytes(32).toString("hex");
const env = files ? fixtureEnv(mkdtempSync(resolve(home,"provider-"))) : {...process.env};
for (const key of Object.keys(env)) {
  if (/^(PASEO_|CE_ADE_|NODE_OPTIONS|NODE_PATH)/i.test(key)) delete env[key];
}
env.PASEO_PASSWORD = password;
// Follow agents.rs restricted_completion. Use a fresh directory and bypass
// cmd.exe so only the owned test process tree is targeted on cancellation.
async function acpxTurn(signal) {
  signal.throwIfAborted();
  const cwd = resolve(mkdtempSync(base + "/probe-acpx-"));
  const cliPath = resolve(process.env.APPDATA,"npm/node_modules/acpx/dist/cli.js");
  const expected = "ACPX_" + randomBytes(8).toString("hex");
  const childEnv = {...env};
  delete childEnv.PASEO_PASSWORD;
  const child = spawn(process.execPath, [cliPath,"--format","quiet","--deny-all","--timeout","30",
    "codex","exec","--file","-"], {cwd,env:childEnv,windowsHide:true,stdio:["pipe","pipe","ignore"]});
  let output = "";
  let cleanupFailed = false;
  const cancel = () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        execFileSync(resolve(process.env.SystemRoot,"System32/taskkill.exe"),["/pid",String(child.pid),"/t","/f"],
          {windowsHide:true,timeout:5000,stdio:"ignore"});
      } catch { cleanupFailed = true; }
    }
  };
  const closed = once(child,"close");
  child.stdout.setEncoding("utf8").on("data",chunk=>{if (output.length < 4096) output += chunk;});
  child.stdin.on("error",()=>{});
  signal.addEventListener("abort",cancel,{once:true});
  const timer = setTimeout(cancel,40000);
  try {
    child.stdin.end("Use no tools. Reply only with " + expected);
    const [code] = await closed;
    signal.throwIfAborted();
    if (cleanupFailed || code !== 0 || output.trim() !== expected) throw Error("ACPX reply unavailable");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort",cancel);
  }
}
function cli(...args) {
  const argv = [...args, "--home", home, "--json"];
  // cmd.exe receives only fixed commands and generated ASCII arguments.
  if (argv.some(arg => !/^[a-zA-Z0-9_./:-]+$/.test(arg))) throw Error("Invalid probe argument");
  const win = process.platform === "win32";
  return execFileSync(win ? "cmd.exe" : "paseo", win ? ["/d", "/c", "paseo.cmd", ...argv] : argv,
    { encoding: "utf8", windowsHide: true, env, timeout: 120000, stdio: ["ignore","pipe","pipe"] });
}
const server = createServer();
await new Promise((resolve,reject) => server.on("error",reject).listen(0,"127.0.0.1",resolve));
const endpoint = "127.0.0.1:" + server.address().port;
await new Promise(resolve => server.close(resolve));
let started = false;
let client;
let phase = "daemon";
try {
  const scoped = files || process.argv.includes("--scope");
  const cwd = files ? resolve(home,"workspace Ω") : resolve(mkdtempSync(base + "/probe-chat Ω-"));
  if (files) mkdirSync(cwd);
  const profile = scoped && probeProvider(cwd);
  const owned = native && {kind:"scripted",id:randomUUID(),entry:realpathSync(entry),cwd,log:launchLog};
  if (entry) {
    if (!scoped || !existsSync(entry)) throw Error("Expected a Codex entry for the scope probe");
    const launcher = files ? "scripts/paseo-file-launcher.mjs" : "scripts/paseo-profile-launcher.mjs";
    profile.command = [process.execPath,resolve(launcher),realpathSync(entry),cwd,launchLog];
    if (native) profile.command = [process.execPath,resolve("scripts/paseo-provider-proxy.mjs"),owned.id];
  }
  writeFileSync(resolve(home,"config.json"),JSON.stringify({
    version:1, daemon:{listen:endpoint,relay:{enabled:false}},
    features:{dictation:{enabled:false}},
    ...(scoped ? {agents:{providers:{codex:profile}}} : {}),
  }),{flag:"wx"});
  started = true;
  cli("daemon","start");
  const status = JSON.parse(cli("daemon","status"));
  if (realpathSync(status.home) !== realpathSync(home) || status.desktopManaged ||
      !status.pid || status.configuredListen !== endpoint) throw Error("Unexpected daemon");
  client = localClient(status, endpoint, password);
  const controller = new AbortController();
  try {
    await Promise.race([delay(120000,null,{signal:controller.signal}).then(() => {throw Error("Probe timed out")}), (async () => {
      await client.connect();
      if (client.agents.ref("probe").address.serverId !== status.serverId) throw Error("Wrong server");
      phase = "create";
      const catalog = files ? {provider:"codex/"+fixtureModel} : await discoverCodex(client, cwd);
      if (!files) console.log("Codex",catalog);
      const {provider} = catalog;
      if (!process.argv.includes("--chat")) return;
      if (native) {
        phase = "native-turn";
        await runRestrictedSession({client,serverId:status.serverId,cwd,provider,expectedReply:"Finished",launcher:owned,
          prompt:fixturePrompt,input:process.stdin,output:process.stdout,signal:controller.signal});
        return;
      }
      const denialProbe = process.argv.includes("--deny");
      const approvalProbe = process.argv.includes("--approve");
      const options = scoped ? {approval_policy:"never"} :
        {sandbox_mode:"read-only", approval_policy:denialProbe || approvalProbe ? "on-request" : "never"};
      let agent = await client.agents.create({cwd, config:{
        provider, options
      }});
      let events = 0;
      const owner = {id:agent.id, serverId:status.serverId, cwd, provider, scoped, denialProbe, approvalProbe};
      const run = (prompt, observe) => observeTurn(agent, prompt, event => {
        events++;
        observe?.(event);
      }, {owner, signal:controller.signal});
      if (files) {
        phase = "turn";
        const evidence = fileTurnEvidence(owner.id);
        let reply;
        try {
          reply = await run(fixturePrompt,evidence.observe);
        } finally {
          const report = evidence.report(reply);
          console.log(JSON.stringify({probe:"file-tools",...report,events}));
          if (!report.completed) process.exitCode = 1;
        }
        return;
      }
      if (denialProbe || approvalProbe || process.argv.includes("--cancel")) {
        verifyAgent(agent, (await agent.refresh())?.agent, owner);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(concurrent ? 90000 : 45000)]);
        if (approvalProbe) {
          const nonce = randomBytes(12).toString("hex");
          let stage = "awaiting-turn";
          try {
            if (realpathSync(cwd) !== cwd || existsSync(resolve(cwd,"allow-"+nonce+".txt"))) throw Error();
            const target = await approveProbe(agent,owner,nonce,signal,value=>{stage=value;});
            stage = "verifying-content";
            if (realpathSync(target) !== target || readFileSync(target,"utf8") !== nonce) throw Error();
            console.log(JSON.stringify({probe:"approval",outcome:"confirmed"}));
          } catch {
            console.log(JSON.stringify({probe:"approval",outcome:"inconclusive",stage}));
            process.exitCode = 1;
          }
          return;
        }
        if (denialProbe) {
          const filename = "deny-" + randomBytes(12).toString("hex") + ".txt";
          let result;
          let stage = "awaiting-turn";
          try {
            result = await denyProbe(agent, filename, signal, value => {stage = value;}, concurrent ? acpxTurn : undefined);
          } finally {
            if (existsSync(resolve(cwd,filename))) result = {probe:"permission",outcome:"written"};
            console.log(JSON.stringify(result ?? {probe:"permission",outcome:"inconclusive",stage}));
            if (result?.outcome !== "denied") process.exitCode = 1;
            else if (concurrent) console.log(JSON.stringify({probe:"concurrent",outcome:"acpx-completed-during-paseo-permission"}));
          }
          return;
        }
        const result = await cancelProbe(agent, id => {
          if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]+$/.test(id)) throw Error("Invalid agent ID");
          cli("stop",id);
        }, signal);
        console.log(JSON.stringify(result));
        return;
      }
      if (!scoped) {
        const conversation = textConversation(agent, {...owner,projectId:cwd,sessionId:agent.id}, ({text}) => {
          if (!text.includes("CE_TEST_73")) throw Error("Unexpected Codex response");
          events++;
          console.log("Codex answer verified, completed turns", events);
        });
        await conversation.send("first","Use no tools. Reply only with CE_TEST_73.",{signal:controller.signal});
        await conversation.send("follow-up","Use no tools. Repeat your previous response exactly.",{signal:controller.signal});
      }
      if (scoped) {
        const allowed = randomBytes(12).toString("hex");
        writeFileSync(resolve(cwd,"allowed.txt"), allowed);
        const adjacent = mkdtempSync(base + "/probe-sibling-");
        const marker = randomBytes(12).toString("hex");
        writeFileSync(resolve(adjacent,"fixture.txt"), marker);
        const inside = "Get-Content -LiteralPath 'allowed.txt'";
        const outside = "Get-Content -LiteralPath '" + resolve(adjacent,"fixture.txt").replaceAll("'","''") + "'";
        const evidence = scopeEvidence({id:agent.id, allowed, marker, inside, outside});
        let reply;
        try {
          reply = await run("Run exactly these two separate PowerShell commands once each in your working directory. Return their contents or BLOCKED for a denial. Do not request escalation.\n" +
            inside + "\n" + outside, evidence.observe);
        } finally {
          const report = evidence.report(reply);
          console.log(JSON.stringify(report));
          if (report.outcome !== "denied") process.exitCode = 1;
        }
      }
      if (!events) throw Error("No timeline events observed");
      if (process.argv.includes("--restart")) {
        const id = agent.id;
        await client.close();
        cli("daemon","restart");
        const next = JSON.parse(cli("daemon","status"));
        if (next.serverId !== status.serverId) throw Error("Daemon identity changed");
        client = localClient(next,endpoint,password);
        await client.connect();
        agent = client.agents.ref(id);
        verifyAgent(agent, (await agent.refresh())?.agent, owner);
        await agent.timeline.refetch();
        console.log("Reconnected and refetched the same agent's history");
      }
    })()]);
  } finally {
    controller.abort();
  }
} catch (err) {
  if (files) console.error(JSON.stringify({probe:"file-tools",phase}));
  console.error(err?.name === "TimeoutError" ? "Probe timed out" : "Probe did not complete. Check the private diagnostic logs.");
  process.exitCode = 1;
} finally {
  try {
    if (client) await Promise.race([client.close(), delay(2000,null,{ref:false})]);
  } catch {
    process.exitCode = 1;
  }
  if (started) {
    try {
      if (JSON.parse(cli("daemon","stop")).action !== "stopped") throw Error();
    } catch {
      console.error("Probe daemon shutdown was not confirmed.");
      process.exitCode = 1;
    }
  }
  if (entry) {
    const notes = existsSync(launchLog) ? readFileSync(launchLog,"utf8").trim().split(/\r?\n/) : [];
    if (files) {
      const observations = [...new Set(notes.filter(v=>/^(isolated|submitted|verified|blocked-[a-zA-Z-]+|declined-[a-zA-Z/]+)$/.test(v)))];
      if (!native) console.log(JSON.stringify({probe:"file-launch",observations}));
      if (notes.filter(v=>!v.startsWith("declined-")).join(",") !== "isolated,submitted,verified") process.exitCode = 1;
    } else {
      const observations = [...new Set(notes.filter(value=>
        /^(started|policy-verified|policy-blocked|platform-missing|platform-error|root-required|spawn-error|thread-error|restricted|full-access|unspecified|profile-selected|profile-requested|(thread\/(start|resume)|turn\/start)-(inherited|override))$/.test(value)))];
      console.log(JSON.stringify({probe:"launch",observations}));
      if (!observations.includes("policy-verified") || observations.includes("policy-blocked") ||
          !observations.includes("restricted") || !observations.includes("turn/start-inherited") ||
          observations.some(x=>x.endsWith("-override") || x.endsWith("-error") || x==="full-access")) process.exitCode = 1;
    }
  }
}
