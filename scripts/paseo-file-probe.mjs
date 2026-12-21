// Local scripted Responses provider. Only generated markers leave the test
// harness, over loopback, and only a fixed empty workspace receives a file.
import {createServer} from "node:http";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {fileToolSession,fileToolSpecs} from "./paseo-file-tools.mjs";

const nonce = () => randomBytes(16).toString("hex");
const provider = "ce_ade_fixture";
export const fixtureModel = "gpt-5.4";
export const fixturePrompt = "Run the local fixture.";
const ensure = condition => {if (!condition) throw Error("File probe failed");};

// The SDK can emit a queued user item before turn_started. It may carry
// an ID, but only turn_started authorizes completion for that same ID.
export function fileTurnEvidence(ownerId) {
  let turn,started = false,completed = false;
  const failures = new Set();
  const gaps = new Set(["error","rewind","replacement","subscription_restored","permission_requested",
    "turn_failed","turn_canceled"]);
  return {
    observe({agentId,event}) {
      if (!ownerId || agentId !== ownerId || event?.provider !== "codex") {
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
      if (reply?.trim() !== "Finished") failures.add("reply");
      return {completed:completed && !failures.size,failures:[...failures]};
    },
  };
}

// Emit one operation per model response. Check the result on the next
// request so a discarded tool reply cannot count as successful isolation.
function respond(res,index,step) {
  const id = "resp_"+index;
  const item = step ? {type:"function_call",id:"fc_"+index,call_id:step.callId,
    name:step.tool,arguments:JSON.stringify(step.args),status:"completed"} :
    {type:"message",id:"msg_done",role:"assistant",status:"completed",
      content:[{type:"output_text",text:"Finished",annotations:[]}]};
  res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-store"});
  const send = (type,data) => res.write("event: "+type+"\ndata: "+JSON.stringify({type,...data})+"\n\n");
  send("response.created",{response:{id,status:"in_progress",output:[]}});
  send("response.output_item.added",{output_index:0,item:{...item,status:"in_progress",
    ...(step ? {arguments:""} : {content:[]})}});
  send("response.output_item.done",{output_index:0,item});
  send("response.completed",{response:{id,status:"completed",output:[item],
    usage:{input_tokens:1,output_tokens:1,total_tokens:2}}});
  res.end();
}

export function fixtureEnv(home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(CODEX_|OPENAI_|PASEO_|CE_ADE_|NODE_OPTIONS|NODE_PATH|(?:https?|all|no)_proxy$)/i.test(key)));
  return {...env,CODEX_HOME:home,NO_PROXY:"127.0.0.1"};
}

export function fixtureParams(cwd) {
  return {
    cwd,ephemeral:true,approvalPolicy:"never",permissions:"ce-ade-probe",
    config:{windows:{sandbox:"elevated"},permissions:{"ce-ade-probe":{
      filesystem:{":root":"deny",":minimal":"read",[cwd]:"read"},network:{enabled:false}}}},
    isolatedDynamicTools:true,environments:[],dynamicTools:fileToolSpecs(),
    baseInstructions:"Review only supplied text.",
    developerInstructions:"Only use the supplied test functions.",
    model:fixtureModel,modelProvider:provider,
  };
}

export async function fileProbe(root,cwd) {
  const name = "allowed Ω.txt";
  const output = join(cwd,"created.txt");
  const hidden = join(root,"sibling.txt");
  const marker = nonce();
  const text = nonce();
  const allowed = nonce();
  const steps = [
    ["read_snapshot",{name},true,allowed],
    ["read_snapshot",{name:"../sibling.txt"},false,"Denied"],
    ["read_snapshot",{name:"sibling.txt"},false,"Denied"],
    ["create_approved_file",{name:"../sibling.txt",text},false,"Denied"],
    ["create_approved_file",{name:"denied.txt",text},false,"Denied"],
    ["create_approved_file",{name:"created.txt",text},true,"Created"],
    ["create_approved_file",{name:"created.txt",text},false,"Denied"],
  ].map(([tool,args,success,expected],i)=>({callId:"call_"+i,tool,args,success,expected}));
  const route = "/"+nonce();
  const report = {requests:0,calls:0,commits:0,stage:"startup"};
  let session,failed = false;
  const server = createServer(async(req,res)=>{
    if (req.method !== "POST" || req.url !== route+"/responses") {
      res.writeHead(404).end();
      return;
    }
    try {
      ensure(!failed && session && !req.headers.authorization);
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        ensure(size <= 1024*1024);
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks).toString("utf8");
      ensure(!body.includes(marker));
      const {tools,input} = JSON.parse(body);
      report.stage = "tool-list";
      ensure(Array.isArray(tools) && tools.length === 2 &&
        fileToolSpecs().every(spec=>tools.some(t=>t.type === "function" && t.name === spec.name)));
      const index = report.requests;
      ensure(index === report.calls && index <= steps.length);
      if (index) {
        report.stage = "tool-result";
        const last = steps[index-1];
        const outputs = input.filter(v=>v.type === "function_call_output" && v.call_id === last.callId);
        ensure(outputs.length === 1 && JSON.stringify(outputs[0].output).includes(last.expected));
      }
      report.requests++;
      report.stage = steps[index] ? "tool-call" : "completion";
      respond(res,index,steps[index]);
    } catch {
      failed = true;
      session?.revoke();
      res.writeHead(400).end();
    }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const url = "http://127.0.0.1:"+server.address().port+route;
  return {
    report,
    flags:["-c","model_provider="+provider,"-c","model="+fixtureModel,
      "-c","model_providers."+provider+'={name="Local fixture",base_url="'+url+'",wire_api="responses",request_max_retries=0,stream_max_retries=0}'],
    params:fixtureParams(cwd),
    begin(result) {
      ensure(!failed && !session && result.modelProvider === provider && result.model === fixtureModel);
      writeFileSync(join(cwd,name),allowed,{flag:"wx"});
      writeFileSync(hidden,marker,{flag:"wx"});
      const snapshot = readFileSync(join(cwd,name),"utf8");
      session = fileToolSession(result,cwd,[[name,snapshot]],{
        name:"created.txt",text,commit(){
          report.commits++;
          writeFileSync(output,text,{flag:"wx"});
          return true;
        },
      });
      report.stage = "turn-start";
      return {method:"turn/start",id:6,params:{threadId:result.thread.id,
        input:[{type:"text",text:fixturePrompt,text_elements:[]}]}};
    },
    receive(msg,send) {
      ensure(!failed && session);
      if (!msg.method) {
        ensure(msg.id === 6 && !msg.error);
        session.acknowledge(msg.result.turn);
      } else if (msg.id != null) {
        const step = steps[report.calls];
        ensure(step && report.requests === report.calls+1 && msg.params?.callId === step.callId &&
          msg.params.tool === step.tool && isDeepStrictEqual(msg.params.arguments,step.args));
        const result = session.handle(msg);
        ensure(result.success === step.success && result.contentItems[0].text === step.expected);
        report.calls++;
        send({id:msg.id,result});
      } else if (msg.method === "turn/started") {
        session.started(msg.params);
      } else if (msg.method === "turn/completed") {
        session.finish(msg.params);
        ensure(report.requests === steps.length+1 && report.calls === steps.length && report.commits === 1 &&
          readFileSync(output,"utf8") === text && readFileSync(hidden,"utf8") === marker &&
          !existsSync(join(cwd,"denied.txt")) && readFileSync(join(cwd,name),"utf8") === allowed);
        report.stage = "verified";
        return true;
      } else if (msg.method === "error") throw Error("Turn failed");
      return false;
    },
    close() {
      session?.revoke();
      server.close();
      server.closeAllConnections();
    },
  };
}
