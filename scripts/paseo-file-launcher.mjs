// Test-only Codex transport for the Paseo smoke test. The daemon may select
// one fixed text turn. It cannot choose the provider, capabilities or paths.
import {spawn} from "node:child_process";
import {appendFileSync,mkdtempSync,realpathSync} from "node:fs";
import {dirname,join,resolve} from "node:path";
import {createInterface} from "node:readline";
import {probeProvider} from "./paseo-bridge.mjs";
import {fileProbe,fixtureEnv,fixtureModel,fixturePrompt} from "./paseo-file-probe.mjs";

const [entry,cwd,log] = process.argv.slice(2);
const native = process.argv[5] === "--native-files";
if (native && !process.connected) throw Error("Missing worker-owned channel");
const root = dirname(cwd);
const base = resolve(import.meta.dirname,"../_reference_/paseo/paseo-testing");
if (dirname(root) !== base || !/^probe-[a-z0-9]{6}$/i.test(root.slice(base.length+1)) ||
    cwd !== join(root,"workspace Ω") || realpathSync(cwd) !== cwd ||
    log !== join(root,"profile-check.txt")) throw Error("Invalid test workspace");
const note = value => appendFileSync(log,value+"\n");
const probe = await fileProbe(root,cwd,native);
const child = spawn(process.execPath,[entry,...probeProvider(cwd).command.slice(1),
  "-c","windows.sandbox=elevated",...probe.flags,"app-server"],{
  cwd,env:fixtureEnv(mkdtempSync(join(root,"codex-"))),windowsHide:true,stdio:["pipe","pipe","ignore"],
});
let stopped = false;
let threadRequest,turnRequest,turn,submitted = false,finished = false;
const seen = new Set();
const categories = new Set(["initialize","thread","turn","model","account","mcpServer","config","skills",
  "experimentalFeature","modelProvider","permissionProfile","accountSession","app","plugin","windowsSandbox",
  "command","fs","process","environment","server","hooks","getConversationSummary"]);
const operations = new Set(["read","list","update","start","resume","fork","write","set","config",
  "status","setupStart","loaded","login","reload","readiness","diagnostics","rateLimits","info",
  "name","goal","metadata","settings","attachment","backgroundTerminals","increment_elicitation",
  "decrement_elicitation","turns","items","timeline","readState","memoryMode","archive"]);
const send = msg => child.stdin.write(JSON.stringify(msg)+"\n");
const forward = msg => process.stdout.write(JSON.stringify(msg)+"\n");
function stop(reason) {
  if (stopped) return;
  stopped = true;
  if (reason) {
    note(reason);
    process.exitCode = 1;
  }
  probe.close();
  child.stdin.end();
  process.stdin.destroy();
}
function inspect(stream,handle) {
  createInterface({input:stream,crlfDelay:Infinity}).on("line",async line=>{
    if (stopped) return;
    try {
      const msg = JSON.parse(line);
      if (!msg || typeof msg !== "object" || Array.isArray(msg)) throw Error();
      await handle(msg);
    } catch {
      stop("blocked-"+probe.report.stage);
    }
  });
}

inspect(process.stdin,async ({method,id,params:p})=>{
  if (method !== "initialized") {
    if (!(Number.isSafeInteger(id) || typeof id === "string" && id) || seen.has(id))
      return stop("blocked-id");
    seen.add(id);
  }
  switch (method) {
    case "initialize":
      return send({id,method,params:{clientInfo:{name:"ce_ade_fixture",version:"1.0.0"},
        capabilities:{experimentalApi:true}}});
    case "initialized": return send({method});
    case "model/list":
    case "thread/loaded/list":
    case "account/read":
    case "account/rateLimits/read":
      return send({id,method,params:{}});
    case "config/read":
      return send({id,method,params:{cwd,includeLayers:false}});
    case "thread/start":
      if (threadRequest != null || p?.cwd !== cwd || (p.model && p.model !== fixtureModel))
        return stop("blocked-thread");
      threadRequest = id;
      return send({id,method,params:probe.params});
    case "turn/start":
      if (submitted || !turn || p?.threadId !== turn.params.threadId ||
          p.input?.length !== 1 || p.input[0]?.type !== "text" || (!native && p.input[0].text !== fixturePrompt))
        return stop("blocked-turn");
      turnRequest = id;
      submitted = true;
      if (native) await probe.connect(p.input[0].text,true);
      if (stopped) return;
      note("submitted");
      return send({...turn,id});
    case "thread/read":
    case "thread/backgroundTerminals/list":
    case "thread/unsubscribe":
    case "turn/interrupt":
      if (!turn || p?.threadId !== turn.params.threadId) return stop("blocked-owner");
      return send({id,method,params:{threadId:p.threadId,...(method === "turn/interrupt" ? {turnId:p.turnId} : {})}});
    default: {
      // A negative JSON-RPC reply lets clients tolerate unsupported queries.
      // Never forward an unrecognized method, parameter or server response.
      if (typeof method !== "string" || !method) return stop("blocked-message");
      const [group,op] = method.split("/");
      const category = categories.has(group) ? group : "unknown";
      const action = operations.has(op) ? op : "unknown";
      if (["turn","command","fs","process","environment","mcpServer"].includes(group) ||
          ["thread/resume","thread/fork","thread/shellCommand","thread/environment/attach"].includes(method))
        return stop("blocked-"+category+"-"+action);
      note("declined-"+category+"/"+action);
      return forward({id,error:{code:-32601,message:"Unavailable in isolated fixture"}});
    }
  }
});

inspect(child.stdout,async msg=>{
  if (!msg.method && msg.id != null && msg.id === threadRequest) {
    if (turn || msg.error) return stop("blocked-response");
    turn = probe.begin(msg.result);
    note("isolated");
  } else if (submitted && !finished && (msg.method || msg.id === turnRequest)) {
    const done = await probe.receive(msg.method ? msg : {...msg,id:turn.id},send);
    if (stopped) return;
    if (msg.method && msg.id != null) return; // host handled the tool request
    if (done) {
      finished = true;
      note("verified");
    }
  } else if (msg.method && (msg.id != null || msg.method.startsWith("turn/"))) {
    return stop("blocked-unsolicited");
  }
  forward(msg);
});
const timer = setTimeout(()=>stop("blocked-timeout"),90000);
child.on("error",()=>stop("blocked-spawn"));
child.stdin.on("error",()=>stop("blocked-input"));
process.stdout.on("error",()=>stop("blocked-output"));
process.stdin.on("end",()=>stop(submitted && !finished ? "blocked-end" : undefined));
child.on("close",code=>{
  clearTimeout(timer);
  stop(code === 0 ? undefined : "blocked-close");
  process.exitCode ||= code ?? 1;
});
