// The simulated daemon launches a separate provider, just as Paseo does.
// The provider has no reference to the host's stdin or stdout.
import assert from "node:assert/strict";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import {spawn} from "node:child_process";
import {createPaseoApi} from "../frontend/scripts/paseo-client.mjs";
import {restrictedTurn} from "./paseo-restricted-turn.mjs";
import {connectRestrictedLauncher,runRestrictedSession} from "./paseo-session.mjs";

const cwd = "C:\\probe Ω";
const prompt = "Offline host check";
if (process.argv[2] === "--launcher") {
  let line = "";
  for await (const data of process.stdin) {
    line += data;
    if (line.endsWith("\n")) break;
  }
  await launch(JSON.parse(line));
  process.stdout.write("completed\n");
} else {
  const launcher = {kind:"offline",id:randomUUID()};
  let emit, exit, detached = false, released = false;
  const agent = {id:"fixture",cwd,provider:"codex",model:"offline",options:{approval_policy:"never"}};
  // Exercise the installed public SDK's agent handles, provider configuration
  // and timeline mapping. Only the daemon and Codex process are simulated.
  const api = createPaseoApi({
    getLastServerInfoMessage:()=>({serverId:"local"}),
    async createAgent({config,initialPrompt,idempotencyKey}) {
      assert.deepEqual(config,{cwd,provider:agent.provider,model:agent.model,providerOptions:agent.options});
      assert.equal(initialPrompt,undefined);
      assert.ok(idempotencyKey);
      return agent;
    },
    async fetchAgent({agentId}) {
      assert.equal(agentId,agent.id);
      return {agent};
    },
    subscribeAgentTimeline(agentId,handler) {
      assert.equal(agentId,agent.id);
      emit = type=>handler({type:"agent_stream",payload:{agentId,
        event:{type,provider:agent.provider,turnId:"sdk-turn"}}});
      return {ready:Promise.resolve(),async release(){released=true;}};
    },
    async sendAgentMessage(agentId,envelope) {
      assert.equal(agentId,agent.id);
      assert.equal(exit,undefined);
      assert.ok(!envelope.includes(launcher.id));
      const child = spawn(process.execPath,[fileURLToPath(new URL("./paseo-provider-proxy.mjs",import.meta.url)),launcher.id],
        {windowsHide:true,stdio:["pipe","pipe","inherit"],timeout:15000});
      exit = once(child,"close");
      child.stdin.write(JSON.stringify(envelope)+"\n");
      emit("timeline");
      emit("turn_started");
      let reply = "";
      for await (const chunk of child.stdout) reply += chunk;
      child.stdin.end();
      assert.equal(reply,"completed\n");
    },
    async waitForFinish(agentId) {
      assert.equal(agentId,agent.id);
      assert.equal((await exit)[0],0);
      emit("turn_completed");
      return {status:"idle",lastMessage:"approved Ω"};
    },
    async detachAgent(agentId) {
      assert.equal(agentId,agent.id);
      detached = true;
    },
  });
  const client = {...api,getConnectionState:()=>({status:"connected"})};
  try {
    const result = await runRestrictedSession({client,serverId:"local",cwd,provider:"codex/offline",
      prompt,input:process.stdin,output:process.stdout,timeoutMs:20000,launcher});
    assert.equal(result.reply,"approved Ω");
    assert.ok(released && detached);
  } finally {
    await client.dispose();
  }
}

async function launch(envelope) {
  const start = {cwd,isolatedDynamicTools:true,thread:{id:"thread",cwd,ephemeral:true,environments:[]},
    activePermissionProfile:{id:"ce-ade-probe",extends:null},instructionSources:[],
    sandbox:{type:"readOnly",networkAccess:false},approvalPolicy:"never"};
  const streamed = [];
  const channel = restrictedTurn(await connectRestrictedLauncher(envelope,start,cwd,prompt,true),6,
    {onDelta:event=>streamed.push(event)});
  const turn = {id:"provider-turn",status:"inProgress"};
  let id = 0;
  const name = "main/example.txt";
  async function call(tool,args,expected) {
    let reply;
    await channel.receive({method:"item/tool/call",id:++id,params:{
      threadId:"thread",turnId:turn.id,callId:"pipe-"+id,tool,arguments:args}},message=>{
        assert.equal(message.id,id);
        assert.equal(reply,undefined);
        reply = message.result;
      });
    assert.equal(reply.success,expected !== null);
    assert.equal(reply.contentItems[0].text,expected ?? "Denied");
  }
  try {
    await channel.receive({method:"turn/started",params:{threadId:"thread",turn}});
    await channel.receive({id:6,result:{turn}});
    await call("list_files",{name:"main"},JSON.stringify([name]));
    await call("read_snapshot",{name:"other/example.txt"},null);
    await call("read_snapshot",{name},"initial");
    await call("edit_approved_file",{name,text:"wrong"},null);
    await call("read_snapshot",{name},"initial");
    await call("patch_approved_file",{name,before:"initial",text:"approved Ω"},"Applied");
    await call("read_snapshot",{name},"approved Ω");
    for (const delta of ["approved"," Ω"]) {
      await channel.receive({method:"item/agentMessage/delta",params:{
        threadId:"thread",turnId:turn.id,itemId:"answer",delta}});
    }
    assert.equal(streamed.map(e=>e.text).join(""),"approved Ω");
    assert.equal(await channel.receive({method:"turn/completed",params:{
      threadId:"thread",turn:{...turn,status:"completed"}}}),true);
  } finally {
    channel.close();
  }
}
