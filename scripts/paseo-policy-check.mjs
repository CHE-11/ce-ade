// Inspect configuration by default. --thread also starts one ephemeral
// thread without sending a prompt. --file-tools runs a scripted loopback
// turn. Never print config, paths, model content or raw errors.
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {mkdirSync,mkdtempSync} from "node:fs";
import {resolve} from "node:path";
import {probeProvider} from "./paseo-bridge.mjs";
import {profileGuard,checkConfiguration,threadFailure,startupFailure,isolatedThreadEvidence} from "./paseo-profile-guard.mjs";
import {fileProbe,fixtureEnv} from "./paseo-file-probe.mjs";

const entry = process.argv[2];
if (!entry) throw Error("Supply the Codex CLI Node entry");
const flags = process.argv.slice(3);
const startThread = flags.includes("--thread");
const noTools = flags.includes("--no-tools");
const files = flags.includes("--file-tools");
const isolated = noTools || files;
if (flags.some(f=>!["--thread","--mxc","--no-tools","--file-tools"].includes(f)) ||
    (isolated && flags.length !== 1)) throw Error("Choose one diagnostic");
mkdirSync("_reference_/paseo/paseo-testing",{recursive:true});
// Keep the app-server's state outside the only readable fixture. In
// particular, never import credentials or hooks from the user's CODEX_HOME.
const root = resolve(mkdtempSync("_reference_/paseo/paseo-testing/probe-policy-"));
const cwd = resolve(root,"workspace Ω");
const home = resolve(root,"home");
mkdirSync(cwd);
mkdirSync(home);
const env = fixtureEnv(home);
const probe = files ? await fileProbe(root,cwd) : null;
const guard = profileGuard(cwd);
const backend = process.argv.includes("--mxc") ? "mxc" : "elevated";
const child = spawn(process.execPath,[resolve(entry), ...probeProvider(cwd).command.slice(1),
  "-c","windows.sandbox="+backend,...(probe?.flags ?? []),"app-server"],
  {cwd,env,stdio:["pipe","pipe","pipe"],windowsHide:true});
let stderr = "";
child.stderr.setEncoding("utf8").on("data",chunk=>{stderr = (stderr+chunk).slice(-8192);});
const closed = new Promise(resolve=>child.once("close",resolve));
const lines = createInterface({input:child.stdout});
const timer = setTimeout(()=>{
  evidence.timeout=true;
  child.stdin.end();
  lines.close();
  child.kill();
},files ? 45000 : 20000);
child.stdin.on("error",()=>{evidence.transportError=true;lines.close();});
const send = msg => child.stdin.write(JSON.stringify(msg)+"\n");
send({method:"initialize",id:1,params:{clientInfo:{name:"ce_ade_probe",version:"1.0.0"},capabilities:{experimentalApi:true}}});
const pending = new Set([2,3,4]);
const evidence = {isolatedHome:true,requestedBackend:backend,probe:files ? "file-tools" :
  noTools ? "no-tools" : startThread ? "thread" : "configuration", fileTools:probe?.report};
child.on("error",()=>{evidence.transportError=true;lines.close();});
try {
  for await (const line of lines) {
    const msg = JSON.parse(line);
    if (probe && evidence.thread === "isolated") {
      if (await probe.receive(msg,send)) break;
      continue;
    }
    if (msg.method != null && msg.id != null) throw Error("Unexpected server request");
    if (msg.method != null) continue;
    const {id,result,error} = msg;
    if (id === 1 && error) {
      evidence.startup = startupFailure(error.message);
      break;
    } else if (id === 1 && result) {
      send({method:"initialized"});
      send({method:"config/read",id:2,params:{cwd,includeLayers:false}});
      send({method:"permissionProfile/list",id:3,params:{cwd}});
      send({method:"windowsSandbox/readiness",id:4,params:{}});
    } else if (pending.delete(id)) {
      if (id === 5) {
        if (isolated) {
          evidence.reviewer = isolatedThreadEvidence(result,cwd);
          evidence.thread = !error && Object.values(evidence.reviewer).every(Boolean) ?
            (files ? "isolated" : "no-tools") : threadFailure(error);
          if (probe && evidence.thread === "isolated") {
            send(probe.begin(result));
            continue;
          }
        } else evidence.thread = guard.response(msg) ? "restricted" : threadFailure(error);
        break;
      } else if (error) evidence[id] = error.code === -32601 ? "unsupported" : "failed";
      else if (id === 2) {
        const c = result.config;
        evidence.defaultProfile = c.default_permissions === "ce-ade-probe";
        Object.assign(evidence,checkConfiguration(c,cwd));
        const profile = c.permissions?.["ce-ade-probe"];
        evidence.minimal = profile?.filesystem?.[":minimal"] === "read";
        evidence.extraGrant = Object.entries(profile?.filesystem ?? {}).some(([key,value])=>
          ![":root",":minimal",cwd].includes(key) && ["read","write"].includes(value));
        evidence.networkDisabled = profile?.network?.enabled === false;
        evidence.inherits = profile?.extends != null;
        evidence.legacySandbox = c.sandbox_mode != null;
        evidence.windowsBackend = ["elevated","unelevated","mxc"].includes(c.windows?.sandbox) ? c.windows.sandbox : "unspecified";
      } else if (id === 3) {
        evidence.listed = result.data?.some(p=>p.id === "ce-ade-probe") ?? false;
      } else {
        evidence.readiness = ["ready","notConfigured","updateRequired"].includes(result.status) ? result.status : "unknown";
        evidence.ready = evidence.readiness === "ready";
      }
      if (!pending.size) {
        if ((!startThread && !isolated) || !ready()) break;
        const params = {cwd,ephemeral:true,approvalPolicy:"never"};
        if (probe) {
          pending.add(5);
          send({method:"thread/start",id:5,params:probe.params});
          continue;
        } else if (noTools) {
          Object.assign(params,{isolatedDynamicTools:true,environments:[],dynamicTools:[],
            baseInstructions:"Review only supplied text.",developerInstructions:"Do not use tools."});
        } else if (!guard.start(5,params)) break;
        params.permissions = "ce-ade-probe";
        params.config = {windows:{sandbox:backend},permissions:{"ce-ade-probe":{
          filesystem:{":root":"deny",":minimal":"read",[cwd]:"read"},network:{enabled:false}}}};
        pending.add(5);
        send({method:"thread/start",id:5,params});
      }
    }
  }
} catch {
  evidence.transportError = true;
} finally {
  probe?.close();
  child.stdin.end();
  const code = await closed;
  clearTimeout(timer);
  if (pending.size && !evidence.startup) evidence.startup = startupFailure(stderr);
  if (code !== 0) evidence.abnormalExit = true;
  console.log(JSON.stringify(evidence));
  if (!ready() || (startThread && evidence.thread !== "restricted") ||
      (noTools && evidence.thread !== "no-tools") ||
      (probe && probe.report.stage !== "verified")) process.exitCode = 1;
}

function ready() {
  return !pending.size && !evidence.timeout && !evidence.transportError && !evidence.abnormalExit &&
    evidence.windowsBackend === backend &&
    evidence.defaultProfile && !evidence.legacySandbox && evidence.rootDenied && evidence.directoryReadable &&
    evidence.exactScope && evidence.listed && (evidence.ready ||
      (isolated && ["notConfigured","updateRequired"].includes(evidence.readiness)));
}
