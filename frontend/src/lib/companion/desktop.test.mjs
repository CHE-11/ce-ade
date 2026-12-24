import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

async function load(path, mocks = {}) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("require", "exports", js)((key) => mocks[key], exports);
  return exports;
}
const access = { send: true, create: true, decide: true };
async function setup() {
  const calls = [];
  const projects = [
    { id: "a", name: "Similar", path: "one" },
    { id: "b", name: "Similar", path: "two" },
    { id: "c", name: "Empty", path: "three" },
  ];
  const target = { project: "two", agent: "Agent", session: "chat", requestId: "r" };
  const state = {
    project: "one",
    activity: {},
    projectSessions: () => undefined,
    runtime: { builtinAgents: ["Agent"] },
    pendingPermissions: { r: { ...target, prompt: "Run", turnId: "turn" } },
    pendingQuestions: {
      q: {
        ...target,
        requestId: "q",
        questions: [{ id: "question", question: "Choose", options: [{ label: "ok" }] }],
      },
    },
    remotePrompt: (...args) => calls.push(args) > 0,
    respondPermission: (...args) => calls.push(args),
    respondQuestion: (...args) => calls.push(args),
  };
  const plan = { turnId: "plan", markdown: "Review this" };
  const mocks = {
    "../../../../companion/src/lib/catalog": await load("../../../../companion/src/lib/catalog.ts"),
    "../stores/agents": {
      useAgents: { getState: () => state },
      historyItems: (x) => x,
      sessionKey: () => "",
    },
    "../stores/projects": { useProjects: { getState: () => ({ projects }) } },
    "../stores/settings": {
      useSettings: {
        getState: () => ({ agents: { customAgents: [] }, settings: { settingsFolder: "folder" } }),
      },
    },
    "../agent-client": {
      agentSessions: async (path) => (path === "three" ? [] : [{ name: "chat", recordId: "rec" + path }]),
      agentSessionHistory: async () => [],
      newAgentSession: async () => ({ recordId: "new" }),
      listAgentPlans: async (path) => (path === "two" ? [{ ...target, active: plan }] : []),
    },
    "../agent-activity": { chatStatus: () => null, activityKey: () => "" },
    "../agent-work-modes": { planBuildAction: () => ({ disabled: false }) },
    "../agent-summary": { chatLabel: (r) => r.name },
    "../agent-models": { selectableAgents: (a) => a },
    "../paths": { newId: () => "fresh", projectKey: (p) => p, sameProject: (a, b) => a === b },
    "../git-client": { chatModeRequest: async () => ({ projects: [] }) },
    "../chat-client": { aiChatList: async () => [{ id: "existing", updatedAt: 0, title: "AI" }] },
    "../stores/chat-mode": { UNFILED: "unfiled" },
    "../stores/ai-chat": {
      createChatSession: () => {
        const session = {
          phase: "idle",
          setProject: (p) => (session.project = p),
          openConversation: async (id) => (session.conversation = { id }),
          sendText: (text) => calls.push([session.project, session.conversation?.id, text]),
        };
        return { useAiChat: { getState: () => session, setState: () => {}, subscribe: () => () => {} } };
      },
    },
  };
  const { desktopBridge } = await load("./desktop.ts", mocks);
  const bridge = desktopBridge(() => []);
  const run = (cmd, permissions = access, active = () => true, scope) => bridge(permissions, active, cmd, "receipt", scope);
  const catalog = await run();
  const chat = catalog.chats.find((c) => c.project === catalog.projects[1].id);
  return { state, calls, run, catalog, chat, plan, projects };
}
test("selected sharing excludes other records, commands and Chat Mode even with identical names", async () => {
  const { run, catalog, chat, calls, projects } = await setup();
  const selected = cmd => run(cmd, access, undefined, {projects:["a"], ai:false});
  const data = await selected();
  assert.deepEqual(data.projects, [catalog.projects[0]]);
  assert.equal(data.chats.length, 1);
  assert.equal(data.ai, false);
  assert.equal(await selected({kind:"read", id:chat.id, limit:60}), false);
  assert.equal(await selected({kind:"send", id:chat.id, text:"test"}), false);
  assert.equal(await selected({kind:"decide", id:chat.id, action:chat.actions[0].id, choice:"once"}), false);
  for (const project of ["", chat.project]) {
    assert.equal(await selected({kind:"create", project, agent:"Agent", text:"test"}), false);
  }
  assert.equal(await selected({kind:"send", id:"existing", text:"test"}), false);
  assert.deepEqual(calls, []);
  projects.push({id:"d", path:"four", name:"Later"});
  assert.equal((await selected()).projects.length, 1);
  assert.equal((await run(undefined, access, undefined, {projects:"all", ai:false})).projects.length, 4);
  const ai = await run(undefined, access, undefined, {projects:[], ai:true});
  assert.deepEqual(ai.chats.map(c => c.id), ["existing"]);
});
test("stop requires permission and the exact live turn in the selected project", async () => {
  const { state, run, chat, calls } = await setup();
  const live = {recordId:"rectwo", running:{turnId:"current"}};
  state.projectSessions = path => path === "two" ? {"": live} : undefined;
  state.stopChat = (...args) => calls.push(args);
  const allowed = {...access, stop:true};
  const stop = {kind:"stop", id:chat.id, turn:"current"};
  assert.equal(await run(stop), false);
  assert.equal(await run(stop, allowed, undefined, {projects:["a"], ai:false}), false);
  assert.equal((await run(undefined, allowed)).chats.find(c => c.id === chat.id).stopTurn, "current");
  assert.equal(await run(stop, allowed), true);
  live.running.turnId = "next";
  assert.equal(await run(stop, allowed), false);
  assert.deepEqual(calls, [["two","Agent","chat"]]);
});
test("targets an inactive record and an empty project without switching the desktop", async () => {
  const { state, calls, run, catalog, chat } = await setup();
  assert.equal(await run({ kind: "send", id: chat.id, text: "continue" }), true);
  assert.deepEqual(calls[0].slice(0, 5), ["two", "Agent", "chat", "rectwo", "continue"]);
  assert.equal(
    await run({ kind: "create", project: catalog.projects[2].id, agent: "Agent", text: "first" }),
    true,
  );
  assert.deepEqual(calls[1].slice(0, 5), ["three", "Agent", "fresh", "new", "first"]);
  assert.equal(state.project, "one");
});
test("revoked access, removed projects and superseded actions never dispatch", async () => {
  const { calls, run, chat, state, projects, plan } = await setup();
  const send = { kind: "send", id: chat.id, text: "continue" };
  assert.equal(await run(send, { ...access, send: false }), false);
  assert.equal(await run(send, access, () => false), false);
  const decide = { kind: "decide", id: chat.id, action: chat.actions[0].id, choice: "once" };
  state.pendingPermissions = {};
  assert.equal(await run(decide), false);
  plan.markdown = "Different proposal";
  assert.equal(await run({ ...decide, action: chat.actions[2].id, choice: "build" }), false);
  projects.splice(1, 1);
  assert.equal(await run(send), false);
  assert.equal(calls.length, 0);
});
test("each pending action uses its exact owner and revision", async () => {
  const { calls, run, chat } = await setup();
  const decide = { kind: "decide", id: chat.id };
  await run({ ...decide, action: chat.actions[0].id, choice: "once" });
  await run({
    ...decide,
    action: chat.actions[1].id,
    choice: "answer",
    answers: [{ id: "question", selected: ["ok"] }],
  });
  await run({ ...decide, action: chat.actions[2].id, choice: "build" });
  assert.deepEqual(calls[0], ["turn", "r", true, "once"]);
  assert.equal(calls[1][0], "q");
  assert.equal(calls[1][1][0].question, "Choose");
  assert.equal(calls[2][6].turnId, "plan");
  assert.equal(calls[2][7], true);
});
test("Chat Mode creation and continuation use the desktop Unfiled collection", async () => {
  const { calls, run } = await setup();
  await run({ kind: "create", project: "", agent: "AI Chat", text: "hello" });
  await run({ kind: "send", id: "existing", text: "continue" });
  assert.deepEqual(calls, [
    ["unfiled", undefined, "hello"],
    ["unfiled", "existing", "continue"],
  ]);
});


test("reconnection checks the new grant before acting on a previously shared chat", async () => {
  const {run,chat,calls}=await setup();
  const cmd={kind:"send",id:chat.id,text:"hello"};
  assert.equal(await run(cmd,access,()=>false),false);
  const restricted={projects:["a"],ai:false};
  assert.equal(await run(cmd,access,()=>true,restricted),false);
  assert.equal(calls.length,0);
  assert.equal(await run(cmd,access,()=>true),true);
  assert.equal(calls.length,1);
});


test("direct commands are deduplicated and cannot target a disconnected phone", async () => {
  const sent=[], calls=[];
  const { desktopDirect }=await load("./direct.ts",{"../git-client":{
    directPoll:async()=>({peers:[{session:"now",device:"phone"}],commands:["now","now","old"].map(session=>({id:"request",thread:"one",value:"text",session}))}),
    directSend:async(...args)=>sent.push(args),
  }});
  const stop=desktopDirect("run").start({
    state(){},command:async(thread,value,id,active)=>{calls.push([thread,value,id,active()]);return true;},
  });
  await new Promise(resolve=>setImmediate(resolve));
  stop();
  assert.deepEqual(calls,[["one","text","request",true]]);
  assert.deepEqual(sent.map(row=>row[2].status),["submitted","submitted"]);
});


test("a reloaded workbench reattaches to a running server with Connect closed", async () => {
  const source = await readFile(new URL("../../components/Panels/ConnectPanel/ConnectPanel.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }});
  for (const run of ["", "running"]) {
    const slots = [], requests = [], attached = [];
    let i = 0, effect;
    const jsx = (_, props) => props;
    const mocks = {
      react: {
        useLayoutEffect() {},
        useEffect(fn) { effect = fn; },
        useRef(value) { return { current: value }; },
        useMemo(fn) { return fn(); },
        useState(value) {
          const key = i++;
          if (!(key in slots)) slots[key] = value;
          return [slots[key], next => { slots[key] = next; }];
        },
      },
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "@tauri-apps/api/window": { getCurrentWindow: () => ({ label: "main" }) },
      "@/lib/cn": { cn: () => "" },
      "@/lib/git-client": { directConnect: async action => {
        requests.push(action);
        return { run, origin: "https://phone.test", port: 7451, devices: [] };
      }},
      "@/lib/companion/routes": { routes: () => ({}) },
      "@/lib/companion/direct": { desktopDirect: id => attached.push(id) },
      "../CompanionPanel/CompanionPanel": { companionSources: () => ({}) },
    };
    const exports = {};
    new Function("require", "exports", outputText)(name => mocks[name] ?? {}, exports);
    exports.ConnectRuntime();
    const cleanup = effect();
    await new Promise(resolve => setImmediate(resolve));
    cleanup?.();
    i = 0;
    exports.ConnectRuntime();
    assert.deepEqual(requests, ["status"]);
    assert.deepEqual(attached, run ? [run] : []);
  }
});

test("missing Direct devices revoke only their linked Relay grants", async () => {
  const {missingLinks}=await load("./routes.ts");
  const records=[{key:"lost",link:"a"},{key:"other",link:"b"},{key:"standalone"},{key:"second",link:"a"}];
  assert.deepEqual(missingLinks(records,[{id:"b"}]),["lost","second"]);
  assert.deepEqual(missingLinks(records,[{id:"a"},{id:"b"}]),[]);
  assert.deepEqual(missingLinks(records,[]),["lost","other","second"]);
});

test("direct and relay share one receipt for simultaneous commands", async () => {
  const {routes}=await load("./routes.ts");
  const bus=routes(), listeners=[];
  let calls=0;
  const transport={start(events){listeners.push(events);return ()=>{};}};
  bus.attach("direct",transport);
  bus.attach("relay",transport);
  const stop=bus.client.start({command:async()=>{calls++;return true;}});
  assert.deepEqual(await Promise.all(listeners.map(x=>x.command("chat","text","same",()=>true))),[true,true]);
  assert.equal(calls,1);
  stop();
});

test("Connect joins old and new layouts once and respects a moved tool", async () => {
  let saved={};
  const layout=await load("../stores/layout.ts",{
    zustand:{create:()=>({})},
    "../sidekick-navigation":{migrateSidekick:value=>value},
    "../workspace-state":{readState:()=>saved},
  });
  const fresh=layout.savedLayout();
  assert.deepEqual(fresh.left.order.slice(-2),["companion","connect"]);
  saved={left:{order:["projects","companion"],topCount:1},right:{order:["search"],topCount:1}};
  assert.deepEqual(layout.savedLayout().left.order.slice(-2),["companion","connect"]);
  saved.bottomTools=["connect"];
  const moved=layout.savedLayout();
  assert.equal(moved.left.order.includes("connect"),false);
  assert.equal(moved.bottomTools.filter(tool=>tool==="connect").length,1);
});

test("local QR has a quiet zone, byte payload and bounded capacity", async () => {
  const {qrPath}=await load("../../components/Panels/ConnectPanel/qr.ts");
  const url="https://phone.example.test/#pair=fixture";
  const pixels=new Set(Array.from(qrPath(url).matchAll(/M(\d+) (\d+)h/g),([,x,y])=>{
    assert.ok(+x>=4 && +x<45 && +y>=4 && +y<45);
    return (+y-4)*41+(+x-4);
  }));
  // Read the first column pair from the bottom, undoing mask zero.
  let bits="";
  for(let y=40;y>=20;y--) for(const x of [40,39])
    bits+=Number(pixels.has(y*41+x)!==((x+y)%2===0));
  assert.equal(bits.slice(0,4),"0100");
  assert.equal(parseInt(bits.slice(4,8)+bits.slice(16,20),2),url.length);
  assert.equal(parseInt(bits.slice(20,24)+bits.slice(32,36),2),104);
  assert.ok(qrPath("a".repeat(230)).includes("M56 "));
  assert.equal(qrPath("a".repeat(231)),null);
});
