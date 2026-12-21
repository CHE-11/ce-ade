// Disposable smoke test only. Select the restrictive test profile at thread
// creation. Never log RPC params or results or modify a supplied policy.
import {spawn} from "node:child_process";
import {appendFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {probeProvider} from "./paseo-bridge.mjs";
import {profileGuard,threadFailure} from "./paseo-profile-guard.mjs";

const [entry, cwd, log, ...args] = process.argv.slice(2);
const note = value => appendFileSync(log, value + "\n");
const platform = Object.fromEntries(["SYSTEMROOT","SYSTEMDRIVE","WINDIR","LOCALAPPDATA",
  "PROGRAMDATA","ALLUSERSPROFILE","PROGRAMFILES","PROGRAMFILES(X86)"].map(name=>[name,process.env[name]]));
if (Object.values(platform).some(value=>!value)) {
  note("platform-missing");
  throw Error("Missing Windows environment");
}
const platformToml = Object.entries(platform).map(([key,value])=>
  JSON.stringify(key)+"="+JSON.stringify(value)).join(",");
const child = spawn(process.execPath, [entry, ...probeProvider(cwd).command.slice(1), "-c","windows.sandbox=mxc",
  "-c","shell_environment_policy.set={"+platformToml+"}", ...args],
  {windowsHide:true,stdio:["pipe","pipe","inherit"]});
const guard = profileGuard(cwd);
let blocked = false;
function block() {
  if (blocked) return;
  blocked = true;
  note("policy-blocked");
  process.exitCode = 1;
  child.stdin.end();
}
// This disposable launcher needs no filesystem, command, configuration
// mutation, MCP, resume, fork or delegation RPCs from the host.
const allowedMethods = new Set(["initialize","initialized","account/read","account/rateLimits/read",
  "config/read","model/list","permissionProfile/list","thread/start","thread/read",
  "thread/unsubscribe","turn/start","turn/interrupt"]);
function inspect(stream, input) {
  createInterface({input:stream, crlfDelay:Infinity}).on("line", line => {
    if (blocked) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return block(); }
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) return block();
    if (input && !allowedMethods.has(msg.method)) return block();
    if (input && ["thread/read","thread/unsubscribe","turn/interrupt"].includes(msg.method) &&
        !guard.owns(msg.params?.threadId)) return block();
    if (input && msg.method === "initialize") {
      if (!msg.params) return block();
      msg.params.capabilities = {...msg.params.capabilities,experimentalApi:true};
    }
    if (input && ["thread/start","turn/start"].includes(msg?.method)) {
      const p = msg.params ?? {};
      if (msg.method === "thread/start" && p.approvalPolicy == null) p.approvalPolicy = "never";
      const override = [p.sandbox,p.sandboxPolicy,p.permissions,p.config?.sandbox_mode,
        p.config?.default_permissions,p.config?.permissions].some(v=>v != null);
      note(msg.method + (override ? "-override" : "-inherited"));
      if (override || !(msg.method === "thread/start" ? guard.start(msg.id,p) : guard.turn(p))) {
        return block();
      }
      if (msg.method !== "turn/start") {
        msg.params.config = {...msg.params.config,windows:{sandbox:"mxc"},
          shell_environment_policy:{set:platform},permissions:{
          "ce-ade-probe":{filesystem:{":root":"deny",":minimal":"read",[cwd]:"read"},network:{enabled:false}}
        }};
        msg.params.permissions = "ce-ade-probe";
        note("profile-requested");
      }
    } else if (!input) {
      const verified = guard.response(msg);
      if (verified == null) {
        if (msg.method != null && msg.id != null) return block();
        process.stdout.write(line+"\n");
        return;
      }
      const result = msg.result;
      const policy = result?.sandbox?.readOnlyAccess ?? result?.sandbox?.read_only_access;
      note(msg.error ? threadFailure(msg.error) : policy?.type === "restricted" ? "restricted" :
        policy?.type === "fullAccess" ? "full-access" : "unspecified");
      if (!verified) return block();
      note("policy-verified");
      note("profile-selected");
    }
    if (!input) process.stdout.write(line+"\n");
    else if (!child.stdin.writableEnded) child.stdin.write(JSON.stringify(msg)+"\n");
  });
}
child.on("spawn", ()=>note("started"));
child.on("error", ()=>{note("spawn-error");process.exitCode=1;});
child.on("close", code => {process.exitCode ||= code ?? 1;process.stdin.destroy();});
child.stdin.on("error", ()=>{process.exitCode=1;});
inspect(process.stdin,true);
inspect(child.stdout,false);
process.stdin.on("end",()=>child.stdin.end());
