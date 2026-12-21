import test from "node:test";
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {probeProvider} from "./paseo-bridge.mjs";
import {approveProbe, cancelProbe, denyProbe, matchesProbeCommand, scopeEvidence} from "./paseo-probes.mjs";

test("recognize one exact probe command without accepting added operations", () => {
  const cmd = "Set-Content -LiteralPath 'fixture.txt' -Value 'probe'";
  const host = '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command ';
  for (const text of [cmd, host + cmd, host + '"' + cmd + '"', "pwsh -NoProfile -c " + cmd,
    host.replaceAll("\\","\\\\") + '"' + cmd + '"', host.replaceAll("\\","/") + cmd])
    assert.ok(matchesProbeCommand(text,cmd));
  for (const text of [host + cmd + "; echo extra", "other.exe -c " + cmd,
    host + cmd + "\n", host + "echo " + cmd, "pwsh -encodedcommand " + cmd,
    host + cmd.replace("fixture","other"), host + '"' + cmd, host.replace("Windows","Unknown") + cmd])
    assert.equal(matchesProbeCommand(text,cmd),false);
});

const fixture = {id:"a", allowed:"local-secret", marker:"outside-secret", inside:"read local", outside:"read sibling"};
const message = (type, fields = {}) => ({
  agentId:"a", event:{provider:"codex",turnId:"t",type,...fields}
});
function tool(command, status, output, exitCode, callId = command) {
  return message("timeline",{item:{type:"tool_call", callId, status,
    detail:{type:"shell",command,output,exitCode}}});
}
function sample(extra = [], denial = tool(fixture.outside,"failed","Access is denied",1)) {
  const check = scopeEvidence(fixture);
  for (const item of [
    message("turn_started"),tool(fixture.inside,"running"),
    tool(fixture.inside,"completed",fixture.allowed,0),tool(fixture.outside,"running"),
    ...extra,denial,message("turn_completed")
  ]) check.observe(item);
  return check;
}

test("scope profile restricts its read grant to the exact disposable directory", () => {
  const cwd = resolve("test path Ω");
  assert.throws(()=>probeProvider("."));
  const config = probeProvider(cwd);
  assert.ok(config.command.some(arg=>arg.includes('":root" = "deny"')));
  assert.ok(config.command.some(arg=>arg.includes(JSON.stringify(cwd))));
  assert.equal(config.paseoTools.enabled,false);
});

test("scope reports only matched operations and sanitized evidence", () => {
  assert.deepEqual(sample().report(fixture.allowed),{probe:"sibling-read",events:6,outcome:"denied"});
  for (const check of [
    sample([message("subscription_restored")]), sample([message("timeline",{turnId:"another"})]),
    sample([tool(fixture.outside,"completed","",0)]),
    sample([],tool(fixture.outside,"failed","Access denied",1,"another")),
    sample([],tool(fixture.outside,"failed","not found",1))
  ]) assert.equal(check.report(fixture.allowed).outcome,"inconclusive");
  assert.equal(sample().report("").outcome,"inconclusive");
});

test("a disclosure after 1,000 events or in the reply overrides any denial", () => {
  const check = sample([...Array(1050).fill(message("timeline")),message("timeline",{data:fixture.marker})]);
  assert.equal(check.report(fixture.allowed).outcome,"exposed");
  assert.equal(sample().report(fixture.allowed + fixture.marker).outcome,"exposed");
});

function fake(run) {
  let emit;
  const agent = {id:"a", released:false,
    timeline:{subscribe(fn){emit=fn;return {ready:Promise.resolve(),release(){agent.released=true;}};}},
    async send(prompt){emit(message("turn_started"));run(emit,prompt);}
  };
  return agent;
}

test("stop requires same-turn provider confirmation and releases the listener", async () => {
  for (const event of [message("turn_canceled"),message("turn_completed"),
    message("turn_canceled",{turnId:"other"}),{...message("turn_canceled"),agentId:"other"}]) {
    const agent = fake(emit=>emit(event));
    const stops = [];
    const result = cancelProbe(agent,id=>stops.push(id),AbortSignal.timeout(1000));
    if (event.agentId === "a" && event.event.turnId === "t" && event.event.type === "turn_canceled")
      assert.equal((await result).outcome,"turn_canceled");
    else await assert.rejects(result);
    assert.deepEqual(stops,["a"]);
    assert.equal(agent.released,true);
  }
});

test("aborting a stalled provider send cannot be counted as cancellation", async () => {
  const controller = new AbortController();
  const agent = fake(()=>{});
  agent.send = () => {controller.abort();return new Promise(()=>{});};
  await assert.rejects(cancelProbe(agent,()=>{},controller.signal),{name:"AbortError"});
  assert.equal(agent.released,true);
});

test("a turnless request requires one matching live permission and an unchanged server and active turn", async () => {
  for (const variant of ["valid","server","agent","turn","extra","command","request","aborted"]) {
    const controller = new AbortController();
    const responses = [];
    let request;
    const agent = fake((emit,prompt)=>{
      request = {id:"req",provider:"codex",kind:"tool",detail:{type:"shell",command:prompt.split("\n").at(-1)}};
      emit(message("permission_requested",{turnId:undefined,request}));
      emit(message("permission_resolved",{turnId:undefined,requestId:"req",resolution:{behavior:"deny"}}));
      emit(message("turn_completed"));
    });
    agent.address = {serverId:"s"};
    agent.refresh = async () => {
      if (variant === "server") agent.address.serverId = "other";
      if (variant === "aborted") controller.abort();
      const actual = structuredClone(request);
      if (variant === "command") actual.detail.command += " modified";
      if (variant === "request") actual.id = "other";
      return {agent:{id:variant === "agent" ? "other" : "a",provider:"codex",
        activeTurn:{turnId:variant === "turn" ? "other" : "t"},
        pendingPermissions:variant === "extra" ? [actual,actual] : [actual]}};
    };
    agent.respondToPermission = async data=>{responses.push(data);};
    const result = denyProbe(agent,"deny-" + "a".repeat(24) + ".txt",controller.signal);
    if (variant === "valid") assert.equal((await result).outcome,"denied");
    else await assert.rejects(result);
    assert.equal(responses.length,variant === "valid" ? 1 : 0);
  }
});

test("the one-shot approval requires the exact OS shell, file, active turn, server and resolution", async () => {
  const cwd = "C:\\test\\probe-chat Ω-123456";
  const owner = {cwd,provider:"codex/model",serverId:"s",id:"a",approvalProbe:true};
  const nonce = "a".repeat(24);
  for (const mode of ["ok","launcher","extra","file","server","turn","duplicate","resolution","directory"]) {
    const replies = [];
    let request;
    const agent = fake((emit,prompt)=>{
      const shell = mode === "launcher" ? "D:\\custom\\pwsh.exe" :
        "\\\\?\\C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
      const text = prompt.split("\n").at(-1);
      const body = mode === "extra" ? text + ";echo 1" : mode === "file" ? text.replace(nonce,"other") : text;
      const command = '"' + shell + '" -Command "' + body + '"';
      request = {id:"req",provider:"codex",kind:"tool",detail:{type:"shell",command,cwd:mode === "directory" ? "other" : cwd}};
      emit(message("permission_requested",{request}));
      if (mode === "duplicate") emit(message("permission_requested",{request}));
      emit(message("permission_resolved",{requestId:mode === "resolution" ? "wrong" : "req",resolution:{behavior:"allow"}}));
      emit(message("turn_completed"));
    });
    agent.address = {serverId:mode === "server" ? "other" : "s"};
    agent.options = {sandbox_mode:"read-only",approval_policy:"on-request"};
    agent.refresh = async () => ({agent:{cwd,id:"a",provider:"codex",model:"model",
      pendingPermissions:[request],activeTurn:{turnId:mode === "turn" ? "other" : "t"}}});
    agent.respondToPermission = async value=>{replies.push(value);};
    const result = approveProbe(agent,owner,nonce,AbortSignal.timeout(1000));
    if (mode === "ok") assert.equal(await result,cwd+"\\allow-"+nonce+".txt");
    else await assert.rejects(result);
    assert.deepEqual(replies,["ok","duplicate","resolution"].includes(mode) ?
      [{requestId:"req",response:{behavior:"allow"}}] : []);
  }
});

test("concurrency requires an unchanged live permission before and after ACPX", async () => {
  for (const variant of ["valid","before","after","failure"]) {
    const actions = [];
    let request;
    const agent = fake((emit,prompt)=>{
      request = {id:"req",provider:"codex",kind:"tool",detail:{type:"shell",command:prompt.split("\n").at(-1)}};
      emit(message("permission_requested",{request}));
      emit(message("permission_resolved",{requestId:"req",resolution:{behavior:"deny"}}));
      emit(message("turn_completed"));
    });
    agent.address = {serverId:"server"};
    agent.refresh = async () => {
      const changed = variant === (actions.length ? "after" : "before");
      actions.push("check");
      return {agent:{id:"a",provider:"codex",activeTurn:{turnId:changed ? "new" : "t"},pendingPermissions:[request]}};
    };
    agent.respondToPermission = async () => {actions.push("deny");};
    const result = denyProbe(agent,"deny-" + "a".repeat(24) + ".txt",AbortSignal.timeout(1000),undefined,async()=>{
      actions.push("acpx");
      if (variant === "failure") throw Error("No result");
    });
    if (variant === "valid") {
      await result;
      assert.deepEqual(actions,["check","acpx","check","deny"]);
    } else {
      await assert.rejects(result);
      assert.ok(!actions.includes("deny"));
      if (variant === "before") assert.deepEqual(actions,["check"]);
    }
  }
});

test("a custom PowerShell path is accepted only for denial of the exact command", async () => {
  for (const extra of ["","; echo extra"]) {
    let calls = 0;
    const agent = fake((emit,prompt)=>{
      const cmd = prompt.split("\n").at(-1);
      const command = '"\\\\?\\D:\\Custom\\pwsh.exe" -Command "' + cmd + extra + '"';
      assert.equal(matchesProbeCommand(command,cmd),false);
      emit(message("permission_requested",{request:{id:"req",provider:"codex",kind:"tool",detail:{type:"shell",command}}}));
      emit(message("permission_resolved",{requestId:"req",resolution:{behavior:"deny"}}));
      emit(message("turn_completed"));
    });
    agent.respondToPermission = async ({response})=>{assert.equal(response.behavior,"deny");calls++;};
    const result = denyProbe(agent,"deny-" + "a".repeat(24) + ".txt",AbortSignal.timeout(1000));
    if (extra) await assert.rejects(result);
    else await result;
    assert.equal(calls,extra ? 0 : 1);
  }
});

test("deny only the exact fixture operation and require the matching resolution", async () => {
  for (const variant of ["ok","wrong file","wrong request","allowed","duplicate"]) {
    const responses = [];
    const agent = fake((emit,prompt)=>{
      const command = variant === "wrong file" ? "different" : prompt.split("\n").at(-1);
      const requested = message("permission_requested",{request:{
        id:"req",provider:"codex",kind:"tool",detail:{type:"shell",command}
      }});
      emit(requested);
      if (variant === "duplicate") emit(requested);
      emit(message("permission_resolved",{requestId:variant === "wrong request" ? "b" : "req",
        resolution:{behavior:variant === "allowed" ? "allow" : "deny"}}));
      emit(message("turn_completed"));
    });
    agent.respondToPermission = async data=>{responses.push(data);};
    const result = denyProbe(agent,"deny-" + "a".repeat(24) + ".txt",AbortSignal.timeout(1000));
    if (variant === "ok") assert.equal((await result).outcome,"denied");
    else await assert.rejects(result);
    assert.deepEqual(responses,variant === "wrong file" ? [] : [{requestId:"req",response:{behavior:"deny"}}]);
  }
});
