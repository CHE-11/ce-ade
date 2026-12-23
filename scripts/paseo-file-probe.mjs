// Local scripted Responses provider. Only generated markers leave the test
// harness, over loopback, and only a fixed empty workspace receives a file.
import {createServer} from "node:http";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {fileToolSpecs} from "./paseo-file-tools.mjs";
import {snapshotSession} from "./paseo-snapshot-host.mjs";
import {restrictedTurn} from "./paseo-restricted-turn.mjs";
import {connectRestrictedLauncher,restrictedTimeline} from "./paseo-session.mjs";
import {isolatedThreadEvidence} from "./paseo-profile-guard.mjs";

const nonce = () => randomBytes(16).toString("hex");
const provider = "ce_ade_fixture";
export const fixtureModel = "gpt-5.4";
export const fixturePrompt = "Run the local fixture.";
const ensure = condition => {if (!condition) throw Error("File probe failed");};

export function fileTurnEvidence(ownerId) {
  return restrictedTimeline(ownerId,"Finished");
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
  if (!step) {
    const position = {item_id:item.id,output_index:0,content_index:0};
    send("response.content_part.added",{...position,part:{...item.content[0],text:""}});
    send("response.output_text.delta",{...position,delta:"Finished"});
    send("response.output_text.done",{...position,text:"Finished"});
    send("response.content_part.done",{...position,part:item.content[0]});
  }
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
    isolatedDynamicTools:true,environments:[],dynamicTools:fileToolSpecs(true),
    baseInstructions:"Review only supplied text.",
    developerInstructions:"Only use the supplied test functions.",
    model:fixtureModel,modelProvider:provider,
  };
}

export async function fileProbe(root,cwd,native = false) {
  const name = "allowed Ω.txt";
  const output = join(cwd,"created.txt");
  const hidden = join(root,"sibling.txt");
  const marker = nonce();
  const text = nonce();
  const allowed = nonce();
  const target = "main/example.txt";
  const steps = (native ? [
    ["read_snapshot",{name:"other/example.txt"},false,"Denied"],
    ["read_snapshot",{name:target},true,"initial"],
    ["edit_approved_file",{name:target,text:"wrong"},false,"Denied"],
    ["read_snapshot",{name:target},true,"initial"],
    ["patch_approved_file",{name:target,before:"initial",text:"approved Ω"},true,"Applied"],
    ["read_snapshot",{name:target},true,"approved Ω"],
  ] : [
    ["read_snapshot",{name:"main/"+name},true,allowed],
    ["read_snapshot",{name:"../sibling.txt"},false,"Denied"],
    ["read_snapshot",{name:"sibling.txt"},false,"Denied"],
    ["create_approved_file",{name:"../sibling.txt",text},false,"Denied"],
    ["create_approved_file",{name:"denied.txt",text},false,"Denied"],
    ["create_approved_file",{name:"main/created.txt",text},true,"Applied"],
    ["create_approved_file",{name:"main/created.txt",text},false,"Denied"],
  ]).map(([tool,args,success,expected],i)=>({callId:"call_"+i,tool,args,success,expected}));
  const route = "/"+nonce();
  const report = {requests:0,calls:0,commits:0,stage:"startup"};
  let session,router,thread,failed = false;
  function attach(channel) {
    session = channel.tools;
    router = restrictedTurn(channel,6,{
      beforeCall(msg) {
        const step = steps[report.calls];
        ensure(step && report.requests === report.calls+1 && msg.params?.callId === step.callId &&
          msg.params.tool === step.tool && isDeepStrictEqual(msg.params.arguments,step.args));
      },
      afterCall(result) {
        const step = steps[report.calls];
        ensure(result.success === step.success && result.contentItems[0].text === step.expected);
        report.calls++;
      },
    });
  }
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
      const expected = fileToolSpecs(true);
      ensure(Array.isArray(tools) && tools.length === expected.length &&
        expected.every(spec=>tools.some(t=>t.type === "function" && t.name === spec.name)));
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
      ensure(!failed && !thread && result.modelProvider === provider && result.model === fixtureModel &&
        Object.values(isolatedThreadEvidence(result,cwd)).every(Boolean));
      thread = result;
      writeFileSync(join(cwd,name),allowed,{flag:"wx"});
      writeFileSync(hidden,marker,{flag:"wx"});
      report.stage = "turn-start";
      const turn = {method:"turn/start",id:6,params:{threadId:result.thread.id,
        input:[{type:"text",text:fixturePrompt,text_elements:[]}]}};
      if (native) return turn;
      const approval = {
        tool:"create_approved_file",text,expires:Date.now()+120000,commit(){
          report.commits++;
          writeFileSync(output,text,{flag:"wx"});
          return true;
        },
      };
      session = snapshotSession(result,cwd,{
        signal:new AbortController().signal,
        active:()=>!failed,
        roots:[{base:cwd,label:"main",access:"edit",entries:[
          {path:name},{path:"created.txt",approval},
        ]}],
      });
      attach({tools:session,finish:session.finish,close:session.revoke});
      return turn;
    },
    async connect(envelope,owned=false) {
      ensure(native && thread && !session && !failed);
      const channel = await connectRestrictedLauncher(envelope,thread,cwd,fixturePrompt,owned);
      if (failed || session) {
        channel.close();
        throw Error("File probe closed");
      }
      attach(channel);
    },
    async receive(msg,send) {
      ensure(!failed && session);
      if (await router.receive(msg,send)) {
        ensure(report.requests === steps.length+1 && report.calls === steps.length &&
          (native ? !existsSync(output) : report.commits === 1 && readFileSync(output,"utf8") === text) &&
          readFileSync(hidden,"utf8") === marker &&
          !existsSync(join(cwd,"denied.txt")) && readFileSync(join(cwd,name),"utf8") === allowed);
        report.stage = "verified";
        return true;
      }
      return false;
    },
    close() {
      failed = true;
      router?.close();
      session?.revoke();
      server.close();
      server.closeAllConnections();
    },
  };
}
