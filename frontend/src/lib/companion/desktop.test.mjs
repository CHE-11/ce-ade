import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

test("desktop releases skip the standalone Companion web build", async () => {
  // Release CI installs only the root pnpm workspace. Companion owns its PostCSS plugins.
  const script = await readFile(new URL("../../../../src-tauri/build.rs", import.meta.url), "utf8");
  assert.doesNotMatch(script, /build-direct\.mjs|\.\.\/companion\//);
});

async function load(path, mocks = {}) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("require", "exports", js)((key) => mocks[key], exports);
  return exports;
}
test("execution computer and draft receipts stay with the original chat and preserve newer edits", async () => {
  const source = await readFile(new URL("../stores/remote-computers.ts", import.meta.url), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const store = {};
  const mocks = {
    zustand: await import("zustand"),
    "../remote/exchange": { Exchange: class {} },
    "../remote/workspaces": { Workspaces: class {} },
    "../git-client": { computerFiles: {} },
    "../agent-context": await import("../agent-context.ts"),
  };
  new Function("require", "exports", "localStorage", js)(key => mocks[key] ?? {}, store, {});
  const local = { text: "local draft", media: [], context: [{ path: "notes.md", text: null }] };
  store.selectComputer("first", "peer", "/project");
  assert.deepEqual(store.useComputers.getState().drafts,{});
  assert.notEqual(store.connectedDraftKey("first","peer"),store.connectedDraftKey("first","other"));
  assert.notEqual(store.connectedDraftKey("first","peer"),store.connectedDraftKey("second","peer"));
  const slot = store.connectedDraftKey("first", "peer");
  const older = store.sendingConnectedDraft(slot);
  const other = store.sendingConnectedDraft(store.connectedDraftKey("first", "other"));
  store.changedConnectedDraft(slot);
  assert.equal(older(), false);
  const first = store.sendingConnectedDraft(slot);
  const second = store.sendingConnectedDraft(slot);
  assert.equal(first(), false);
  assert.equal(second(), true);
  assert.equal(second(), false);
  assert.equal(other(), true);
  store.selectComputer("first", "peer", "/project", local);
  const state = store.useComputers.getState;
  const draft = state().drafts.firstpeer;
  assert.deepEqual(draft.paths, ["/project/notes.md"]);
  await store.trackSubmission("firstpeer", draft, Promise.resolve(false));
  assert.equal(state().drafts.firstpeer.text, "local draft");
  const sent = store.trackSubmission("firstpeer", draft, Promise.resolve(true));
  store.selectComputer("second", "other", "/second", local);
  store.setRemoteDraft("firstpeer", { ...draft, text: "newer" });
  await sent;
  assert.equal(state().targets.first, "peer");
  assert.equal(state().targets.second, "other");
  assert.equal(state().drafts.firstpeer.text, "newer");
  assert.deepEqual(state().drafts.secondother.paths, ["/second/notes.md"]);
  await store.trackSubmission("secondother", state().drafts.secondother, Promise.resolve(true));
  assert.equal(state().drafts.secondother.text, "");
  assert.equal(local.text, "local draft");
  store.selectComputer("first", "", "/project");
  assert.equal(state().targets.first, "");
  assert.equal(state().drafts.firstpeer.text, "newer");
});

const access = { send: true, create: true, decide: true };
test("remote composer choices reach the queued turn of the inactive project", async () => {
  const source = await readFile(new URL("../stores/agents.ts", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("    remotePrompt: (project,"), source.indexOf("    prepareSession: loadHistory"));
  const js = ts.transpileModule("const store = {"+body+"};", {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const sessions = new Map(["active","other"].map(project=>[project,{
    chat:{name:"chat",agent:"Agent",recordId:"record",model:"one",thinking:"low",fast:true,queue:[]},
  }]));
  const saved = [];
  const mocks = {
    sessionKey:()=> "chat", projectKey:p=>p, sessionsFor:p=>sessions.get(p),
    patchOwnedSession:(p,key,patch)=>Object.assign(sessions.get(p)[key],patch()),
    resolveQueue:(_,queue)=>queue,
    savedChatOptions:()=>({}), planBuildAction:()=>({}), preferences:()=>({}),
    isThinkingLevel:level=>level==="high", newId:()=> "turn",
    queueOptions:({model,thinking,fast})=>({model,thinking,fast}),
    get:()=>({project:"active"}), sameProject:(a,b)=>a===b, backgroundRunning:sessions,
    saveChatOptions:(p,s)=>saved.push([p,s.name,s.model,s.thinking]), runNext:(key,p)=>{sessions.get(p)[key].running={turnId:"turn"};},
  };
  const prompt = new Function(...Object.keys(mocks),js+"\nreturn store.remotePrompt;")(...Object.values(mocks));
  const send = thinking=>prompt("other","Agent","chat","record","hello",[],undefined,false,{model:"two",thinking});
  assert.equal(send("invalid"),false);
  assert.equal(send("high"),true);
  const turn=sessions.get("other").chat.queue[0];
  assert.deepEqual([turn.model,turn.thinking,turn.fast],["two","high",null]);
  assert.equal(sessions.get("active").chat.queue.length,0);
  assert.equal(send("high"),false);
  const follow = (record, text) => prompt("other","Agent","chat",record,text,[],undefined,false,undefined,undefined,undefined,true);
  const running = sessions.get("other").chat.running;
  assert.equal(follow("stale","wrong"),false);
  assert.equal(follow("record","next"),true);
  assert.equal(follow("record","last"),true);
  assert.equal(sessions.get("other").chat.running,running);
  assert.deepEqual(sessions.get("other").chat.queue.map(q=>q.text),["hello","next","last"]);
  assert.equal(sessions.get("active").chat.queue.length,0);
  assert.deepEqual(saved,[["other","chat","two","high"]]);
});
test("push alerts respect selected projects even for background turns", async () => {
  const {sharesAlert} = await setup();
  const grant = {access, scope:{projects:["b"]}};
  const alert = {project:"two", agent:"Agent", session:"chat", event:"done"};
  assert.equal(sharesAlert(grant, alert), true);
  assert.equal(sharesAlert(grant, {...alert, project:"one"}), false);
  assert.equal(sharesAlert(grant, {...alert, session:"synced-private"}), false);
  assert.equal(sharesAlert(undefined, alert), false);
});
test("alert chat ids match the shared catalog conversation", async () => {
  const { alertChatId, catalog, chat } = await setup();
  const id = await alertChatId({ project: "two", agent: "Agent", session: "chat", event: "done" }, { access });
  assert.equal(id, chat.id);
  assert.equal(catalog.chats.some((row) => row.id === id || row.segment === id), true);
  assert.equal(await alertChatId({ project: "two", agent: "Agent", session: "chat", event: "done" }, { thread: "legacy" }), "legacy");
});
test("push counts shared chats once without marking unseen chats read", async () => {
  const { alertDetails, state, chat } = await setup();
  const detail = { project: "two", agent: "Agent", session: "chat", event: "question" };
  const key = ["one", "Agent", "chat"].join("\0");
  state.activity[key] = { activity: { kind: "done" }, seen: false };
  const all = await alertDetails(detail, { access }, () => true);
  assert.deepEqual(all, { chat: chat.id, badge: 2 });
  assert.equal(state.activity[key].seen, false);
  const scoped = await alertDetails(detail, { access, scope: { projects: ["b"] } }, () => true);
  assert.deepEqual(scoped, { chat: chat.id, badge: 1 });
});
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
    markSeen: (project, agent, session) => {
      const key = project + "\0" + agent + "\0" + session;
      const record = state.activity[key];
      if (!record || record.seen || record.activity.kind !== "done") return;
      state.activity = { ...state.activity, [key]: { ...record, seen: true } };
    },
    projectSessions: () => undefined,
    runtime: { builtinAgents: ["Agent"] },
    pendingPermissions: { r: { ...target, prompt: "Run", turnId: "turn", reason: "Custom Rule: deploy" } },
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
  const stored = new Map();
  const settingsObj = { settingsFolder: "folder", defaultProjectsFolder: "" };
  const mocks = {
    "../workspace-state": {readState:(k,fallback)=>stored.get(k)??fallback,writeState:(k,v)=>stored.set(k,v)},
    "../../../../companion/src/lib/catalog": await load("../../../../companion/src/lib/catalog.ts"),
    "./provider-chain": await load("./provider-chain.ts", {
      "../workspace-state": {readState:(k,fallback)=>stored.get(k)??fallback,writeState:(k,v)=>stored.set(k,v)},
    }),
    "../stores/agents": {
      savedChatOptions: () => ({model:"one",thinking:"low"}),
      savedWorkMode: () => "agent",
      useAgents: { getState: () => state },
      historyItems: (x) => x,
      sessionKey: () => "",
      composerDraftKey: (...parts) => parts.join("/"),
    },
    "../stores/projects": {
      useProjects: {
        getState: () => ({
          projects,
          ensure: async (path) => {
            const existing = projects.find((p) => p.path === path);
            if (existing) return existing;
            const created = { id: "p-" + projects.length, name: path.split("/").pop(), path, localPath: true };
            projects.push(created);
            return created;
          },
        }),
      },
    },
    "../ai-chat-models": await load("../ai-chat-models.ts"),
    "../stores/settings": {
      useSettings: {
        getState: () => ({ aiChat: settingsObj.aiChat ?? {}, agents: { customAgents: [], models:{Agent:"one"}, hiddenModels:{Agent:["hidden"]}, approvalAskModel: "review-model", approvalAskThinking: "low" }, settings: settingsObj }),
      },
    },
    "../git-client": {
      discoverRepos: async path => ({path}),
      createProject: async (parent, name) => {
        calls.push(["createProject", parent, name]);
        return parent + "/" + name;
      },
      listWorktrees: async (path, repo) => [{path, main:repo === "."}, {path:path==="two" ? "host/local/fix" : path+"/fix", branch:"fix"}, {path:path+"/gone", missing:true}],
      createWorktree: async (...args) => {
        calls.push(["create", ...args]);
        return "host/local/" + args[2];
      },
    },
    "../tree": {collectRepos: root => [root]},
    "../agent-client": {
      setSessionWorktree: async (...args) => calls.push(["bind", ...args]),
      agentSessions: async (path) => (path === "three" ? [] : [{ name: "chat", recordId: "rec" + path, cwd:path+"/fix" }]),
      agentSessionHistory: async () => [],
      newAgentSession: async () => ({ recordId: "new" }),
      listAgentPlans: async (path) => (path === "two" ? [{ ...target, active: plan }] : []),
    },
    "../agent-activity": {
      activityKey: (...parts) => parts.join("\0"),
      chatStatus: (record) => {
        if (!record) return null;
        if (record.activity.kind === "done" && !record.seen)
          return { kind: "attention", label: "Needs Attention", detail: "The agent finished this chat." };
        return record.activity;
      },
    },
    "../agent-work-modes": { planBuildAction: () => ({ disabled: false }) },
    "../agent-mentions": {
      displayMentions: (text) => text,
      contextMentionToken: (item) => item.token ?? null,
      mentionSpans: (text) => [...text.matchAll(/@(\S+)/g)].map(([, token]) => ({ token })),
    },
    "../agent-context": { AGENT_FLUSH_DRAFT_EVENT: "flush", AGENT_MOVE_DRAFT_EVENT: "move", AGENT_DRAFT_PRESENCE_EVENT: "presence" },
    "../agent-summary": { chatLabel: (r) => r.name },
    "../agent-models": await load("../agent-models.ts"),
    "../use-online": { isOnline: () => true },
    "../stores/agent-catalog": { useAgentCatalog: {getState:()=>({
      catalog:{Agent:["one","two","hidden"].map(id=>({id,name:id,internal:"desktop only"}))},
      advertised:null, probing:[], modelsLoading:false, ensureModels:async()=>null,
    })}},
    "../paths": { relativeTo:(base,p)=>p.slice(base.length+1), joinPath:(p,f)=>p+"/"+f, fileName:p=>p.split("/").pop(), newId: () => "fresh", projectKey: (p) => p, sameProject: (a, b) => a === b },
    "../chat-client": {
      aiChatList: async () => [{ id: "existing", updatedAt: 0, title: "AI" }],
      aiChatStatus: async () => ({ keys: [{ provider: "vercel", configured: true }] }),
    },
    "../approval-ask": {
      approvalCommand: (request) => ({ command: request.prompt, cwd: undefined, full: request.prompt }),
      collectApprovalScripts: async () => [],
      approvalAskPrompt: () => "review prompt",
      APPROVAL_ASK_INSTRUCTIONS: "review",
    },
    "../ai-chat-gateway": {
      listGatewayModels: async () => [{ id: "review-model", name: "Review model" }],
      generateApprovalReview: async () => "Verdict: Safe",
      gatewayErrorText: (caught) => String(caught?.message ?? caught),
    },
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
  const { desktopBridge, sharesAlert, alertChatId, alertDetails } = await load("./desktop.ts", mocks);
  const bridge = desktopBridge();
  const run = (cmd, permissions = access, active = () => true, scope) => bridge(permissions, active, cmd, "receipt", scope);
  const catalog = await run();
  const chat = catalog.chats.find((c) => c.project === catalog.projects[1].id);
  return { stored, state, calls, run, catalog, chat, plan, projects, settingsObj, sharesAlert, alertChatId, alertDetails, client:mocks["../agent-client"],gateway:mocks["../ai-chat-gateway"],desktopBridge };
}
test("a provider change keeps one conversation, history, worktree and routing across reconnects", async()=>{
  const {state,calls,run,catalog,client,desktopBridge,alertDetails}=await setup();
  state.runtime.builtinAgents.push("Other");
  const first=catalog.chats.find(c=>c.project===catalog.projects[0].id);
  const change={kind:"switchProvider",id:first.id,segment:first.segment,agent:"Other",text:"continue here"};
  const oldList=client.agentSessions;
  let created=false;
  client.agentSessions=async(path,agent)=>agent==="Agent" ? oldList(path) :
    created && path==="one" ? [{name:"fresh",recordId:"new",cwd:"one/fix"}] : [];
  client.newAgentSession=async()=>{created=true;return {recordId:"new"};};
  client.agentSessionHistory=async(path,agent)=>[{kind:"message",text:agent==="Agent"?"earlier":"later"}];
  assert.equal(await run(change,{...access,create:false}),false);
  assert.equal(await run({...change,agent:"disabled"}),false);
  assert.equal(await run({...change,segment:"stale"}),false);
  assert.equal(await run(change,access,()=>true,{projects:["b"]}),false);
  assert.equal(created,false);
  assert.equal(await run(change),true);
  assert.equal(calls[0][0],"bind");
  assert.equal(calls[0].at(-1),"one/fix");
  assert.deepEqual(calls[1].slice(0,5),["one","Other","fresh","new","continue here"]);
  assert.match(calls[1][9].context,/earlier/);
  assert.equal(await run(change),false);
  const bridge=desktopBridge();
  const request=cmd=>bridge(access,()=>true,cmd);
  await request({kind:"read",id:first.id,limit:60});
  const next=await request();
  const visible=next.chats.filter(c=>c.project===first.project);
  assert.equal(visible.length,1);
  const [chat]=visible;
  assert.equal(chat.id,first.id);
  assert.equal(chat.title,first.title);
  assert.equal(chat.agent,"Other");
  const alert = await alertDetails({project:"one",agent:"Other",session:"fresh",event:"done"},
    {access,scope:{projects:["a"]}},()=>true);
  assert.deepEqual(alert,{chat:first.id,badge:0});
  assert.deepEqual(chat.messages,[{role:"Agent",text:"earlier"},{role:"Other",text:"later"}]);
  assert.equal(await request({kind:"send",id:first.id,segment:first.segment,text:"stale"}),false);
  const bind = {kind:"worktree", project:first.project, id:first.id, worktree:null};
  const before = calls.length;
  assert.equal(await request(bind), false);
  assert.equal(await request({...bind,segment:first.segment}), false);
  assert.equal(calls.length, before);
  state.project = "two";
  assert.equal(await request({...bind,segment:chat.segment}), true);
  assert.deepEqual(calls.at(-1), ["bind","one","Other","fresh","new",null]);
  assert.equal(await request({kind:"send",id:first.id,segment:chat.segment,text:"next"}),true);
  assert.equal(calls.at(-1)[1],"Other");
});
test("desktop drafts reach an open chat and are consumed only by a matching phone send", async (t) => {
  const { stored, state, calls, run, chat } = await setup();
  const events = [];
  const previous = globalThis.window;
  globalThis.window = new EventTarget();
  t.after(() => { globalThis.window = previous; });
  for (const name of ["flush", "move", "presence"]) window.addEventListener(name, (e) => events.push([name, e.detail]));
  const key = "two/Agent/chat";
  const draft = "check @file and @gone";
  stored.set(key, draft);
  const read = async (permissions) => (await run(undefined, permissions)).chats.find((c) => c.id === chat.id);
  assert.equal("draft" in await read(), false);
  await run({ kind: "read", id: chat.id, limit: 60 });
  assert.equal((await read()).draft, draft);
  assert.equal("draft" in await read({ ...access, send: false }), false);
  stored.set(key, "x".repeat(32001));
  assert.equal("draft" in await read(), false);
  stored.set(key, draft);

  state.project = "two";
  state.attachments = { "": { context: [{ id: "a", token: "file" }, { id: "b", token: "gone" }, { id: "c" }], media: [{ id: "m" }] } };
  const removed = [];
  state.clearRewind = () => {};
  state.clearContext = () => removed.push("context");
  state.removeMedia = (id) => removed.push(id);
  assert.equal((await read()).draftAttachments, 2);

  const send = (text, base) => run({ kind: "send", id: chat.id, text, draft: base });
  assert.equal(await send("unrelated"), true);
  assert.equal(await send("from an old copy", "older draft"), true);
  assert.equal(stored.get(key), draft);
  assert.deepEqual(removed, []);
  assert.equal(calls.at(-1)[10], undefined);

  const prompt = state.remotePrompt;
  state.remotePrompt = () => false;
  assert.equal(await send(draft, draft), false);
  assert.equal(stored.get(key), draft);
  state.remotePrompt = prompt;

  events.length = 0;
  assert.equal(await send("check @file now", draft), true);
  assert.deepEqual(calls.at(-1)[10], { context: [{ id: "a", token: "file" }, { id: "c" }], media: [{ id: "m" }] });
  assert.equal(stored.get(key), "");
  assert.deepEqual(removed, ["context", "m"]);
  assert.deepEqual(events, [["flush", undefined], ["move", [key]], ["presence", undefined]]);
  assert.equal((await read()).draft, "");
});
test("Companion lists only visible models and validates selections against the target provider", async () => {
  const {run,catalog,calls,chat}=await setup();
  assert.deepEqual(catalog.providers.map(p=>p.id),["Agent"]);
  assert.deepEqual(catalog.providers[0].models.map(m=>m.id),["one","two"]);
  assert.equal(JSON.stringify(catalog.providers).includes("desktop only"),false);
  assert.deepEqual(chat.inference,{model:"one",thinking:"low"});
  assert.ok(catalog.thinkingLevels.some(level=>level.id==="high"));
  assert.equal((await run(undefined,{...access,send:false})).providers,undefined);
  assert.equal((await run(undefined,access,undefined,{projects:[]})).providers,undefined);
  const send={kind:"send",id:chat.id,text:"continue"};
  const create={kind:"create",agent:"Agent",project:chat.project,text:"start"};
  for(const inference of [null,{}, {model:"hidden",thinking:null},{model:"gone",thinking:"high"},
    {model:"two",thinking:"invalid"},{model:3,thinking:null}]) {
    assert.equal(await run({...send,inference}),false);
    assert.equal(await run({...create,inference}),false);
  }
  assert.equal(calls.length,0);
  const inference={model:"two",thinking:"high"};
  assert.equal(await run({...send,inference}),true);
  assert.equal(await run({...create,inference}),true);
  assert.deepEqual(calls.map(call=>call[8]),[inference,inference]);
});
test("worktree creation binds the host path for the selected project before dispatch", async () => {
  const { run, catalog, chat, calls } = await setup();
  const [first, second] = catalog.projects;
  assert.equal(chat.worktree, "fix");
  assert.deepEqual(second.worktrees.map(w => w.name), ["fix"]);
  assert.equal(JSON.stringify(second).includes("two/"), false);
  const create = worktree => run({kind:"create", project:second.id, agent:"Agent", text:"start", worktree});
  assert.equal(await create({id:first.worktrees[0].id}), false);
  assert.equal(await create({repo:second.repos[0].id,branch:"../escape"}), false);
  assert.deepEqual(calls, []);
  assert.equal(await create({id:second.worktrees[0].id}), true);
  assert.deepEqual(calls[0], ["bind","two","Agent","fresh","new","host/local/fix"]);
  assert.equal(calls[1][4], "start");
  assert.equal(await create({repo:second.repos[0].id,branch:"feature/one"}), true);
  assert.deepEqual(calls[2], ["create","two",".","worktree-feature-one","feature/one","HEAD"]);
  assert.equal(calls[3].at(-1), "host/local/worktree-feature-one");
  assert.equal(calls[4][4], "start");
});
test("a pending worktree bind excludes competing provider changes and releases on failure", async () => {
  const {run, state, catalog, client, desktopBridge} = await setup();
  const chat = catalog.chats.find(c=>c.project===catalog.projects[0].id);
  state.runtime.builtinAgents.push("Other");
  state.project = "two";
  const bind = {kind:"worktree",project:chat.project,id:chat.id,segment:chat.segment,worktree:null};
  let rejectBind;
  const started = new Promise(resolve => {
    client.setSessionWorktree = () => new Promise((_,reject)=>{rejectBind=reject;resolve();});
  });
  const pending = run(bind);
  await started;
  const other = desktopBridge();
  assert.equal(await other(access,()=>true,{kind:"switchProvider",id:chat.id,segment:chat.segment,agent:"Other",text:"continue"}), false);
  assert.equal(await other(access,()=>true,{kind:"send",id:chat.id,segment:chat.segment,text:"wait"}), false);
  rejectBind(new Error("bind failed"));
  await assert.rejects(pending,/bind failed/);
  client.setSessionWorktree = async()=>{};
  assert.equal(await run(bind), true);
});
test("only idle shared chats can switch worktrees", async () => {
  const { run, catalog, calls, state } = await setup();
  const project = catalog.projects[0];
  const chat = catalog.chats.find(c => c.project === project.id);
  const change = {kind:"worktree", project:project.id, id:chat.id, worktree:null};
  state.project = "two";
  assert.equal(await run(change, {...access, create:false}), false);
  assert.equal(await run({...change, project:catalog.projects[1].id}), false);
  state.projectSessions = () => ({"":{running:{turnId:"busy"}}});
  assert.equal(await run(change), false);
  state.projectSessions = () => undefined;
  assert.equal(await run(change), true);
  assert.deepEqual(calls, [["bind","one","Agent","chat","recone",null]]);
});
test("selected sharing excludes other records, commands and Chat Mode even with identical names", async () => {
  const { run, catalog, chat, calls, projects } = await setup();
  const selected = cmd => run(cmd, access, undefined, {projects:["a"], ai:false});
  const data = await selected();
  assert.deepEqual(data.projects, [catalog.projects[0]]);
  assert.equal(data.chats.length, 1);
  assert.equal("ai" in data, false);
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
  assert.deepEqual(ai.chats, []);
});
test("archive requires an explicit grant and closes only the idle shared record", async () => {
  const { state, calls, run, catalog, chat } = await setup();
  state.closeChats = async (...args) => { calls.push(args); return {closed:args[2]}; };
  const allowed = {...access, archive:true};
  const first = catalog.chats.find(c => c.project === catalog.projects[0].id);
  const archive = {kind:"archive", id:first.id, segment:first.segment};
  assert.equal(await run(archive), false);
  assert.equal(await run(archive, allowed, undefined, {projects:["b"]}), false);
  assert.equal(await run({...archive, segment:"old"}, allowed), false);
  assert.equal(await run({kind:"archive", id:chat.id, segment:chat.segment}, allowed), false);
  state.projectSessions = () => ({"":{running:{turnId:"live"}}});
  assert.equal(await run(archive, allowed), false);
  state.projectSessions = () => undefined;
  assert.equal(await run(archive, allowed), true);
  assert.deepEqual(calls, [["one","Agent",["chat"]]]);
  state.closeChats = async () => ({closed:[], error:"failed"});
  assert.equal(await run(archive, allowed), false);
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
  assert.equal(chat.actions[0].reason, "Custom Rule: deploy");
  assert.deepEqual(calls[0], ["turn", "r", true, "once"]);
  assert.equal(calls[1][0], "q");
  assert.equal(calls[1][1][0].question, "Choose");
  assert.equal(calls[2][6].turnId, "plan");
  assert.equal(calls[2][7], true);
});
test("companion allow-all choices reach the desktop permission answer", async () => {
  const turn = await setup();
  assert.equal(await turn.run({ kind: "decide", id: turn.chat.id, action: turn.chat.actions[0].id, choice: "allowTurn" }), true);
  assert.deepEqual(turn.calls[0], ["turn", "r", true, "allowTurn"]);
  const chat = await setup();
  assert.equal(await chat.run({ kind: "decide", id: chat.chat.id, action: chat.chat.actions[0].id, choice: "allowChat" }), true);
  assert.deepEqual(chat.calls[0], ["turn", "r", true, "allowChat"]);
});
test("a provider approval that names only its turn reaches Companion and can be answered", async () => {
  // The daemon sends no project, agent or session. Run the store's real handler on its payload.
  const source = await readFile(new URL("../stores/agents.ts", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("    applyPermissionRequest: (request) => {"), source.indexOf("    clearPermissionRequest: (requestId)"));
  const js = ts.transpileModule("const store = {" + body + "};", { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const { run, state, calls, chat } = await setup();
  state.pendingPermissions = {};
  state.pendingQuestions = {};
  state.active = { agent: "Other", name: "elsewhere" };
  const alerts = [];
  const mocks = {
    turnOwners: new Map([["turn", { project: "two", agent: "Agent", session: "chat" }]]),
    get: () => state, set: (patch) => Object.assign(state, patch(state)),
    allowAllTurns: new Set(), chatAllowsAll: () => false, isCommand: () => false, reconcileCommands: () => {},
    useCommands: { getState: () => ({ running: {}, history: {} }) }, commandKey: () => "",
    watchingPermissionTurn: () => false, companionApprovalDetail: (project, agent, session) => ({ project, agent, session }),
    window: { dispatchEvent: (event) => alerts.push(event.detail) },
    useSettings: { getState: () => ({ agents: {} }) }, alertAgentApproval: async () => {},
  };
  const apply = new Function(...Object.keys(mocks), js + "\nreturn store.applyPermissionRequest;")(...Object.values(mocks));
  apply({ turnId: "turn", requestId: "p", toolCall: { title: "Deploy", rawInput: { command: "deploy" } }, prompt: "deploy", reason: "Provider request" });
  const rows = (await run()).chats.filter((c) => c.actions.some((a) => a.kind === "approval"));
  assert.deepEqual(rows.map((c) => c.id), [chat.id]);
  assert.deepEqual(alerts, [{ project: "two", agent: "Agent", session: "chat" }]);
  const action = rows[0].actions.find((a) => a.kind === "approval");
  assert.equal(action.title, "Deploy");
  assert.equal(await run({ kind: "decide", id: chat.id, action: action.id, choice: "once" }), true);
  assert.deepEqual(calls, [["turn", "p", true, "once"]]);
});
test("Companion filters cached Gateway choices and the saved review default on each publication", async () => {
  const { run, settingsObj } = await setup();
  const before = (await run()).approvalAsk;
  assert.deepEqual(before.models.map(row => row.id), ["review-model"]);
  settingsObj.aiChat = { hiddenModels: { vercel: ["review-model"] } };
  const hidden = (await run()).approvalAsk;
  assert.deepEqual(hidden.models, []);
  assert.equal(hidden.model, "");
  settingsObj.aiChat = {};
  assert.deepEqual((await run()).approvalAsk, before);
});
test("a stalled model list does not hold back a waiting approval", async () => {
  const { gateway, desktopBridge } = await setup();
  gateway.listGatewayModels = () => new Promise(() => {});
  const bridge = desktopBridge();
  const timeout = new Promise((resolve) => setTimeout(resolve, 2000, "stalled").unref());
  for (let i = 0; i < 2; i++) {
    const catalog = await Promise.race([bridge(access, () => true), timeout]);
    assert.notEqual(catalog, "stalled");
    assert.ok(catalog.chats.some((c) => c.actions.some((a) => a.kind === "approval")));
    assert.equal(catalog.approvalAsk.model, "review-model");
    assert.equal(catalog.approvalAsk.ready, false);
  }
});
test("a huge approval is shortened visibly and still answers the full request", async () => {
  const { run, state, chat, calls } = await setup();
  state.pendingPermissions.r.toolCall = { title: "Write", rawInput: { content: "x".repeat(3_000_000) } };
  const action = (await run()).chats.find((c) => c.id === chat.id).actions[0];
  assert.ok(action.body.length < 21000);
  assert.match(action.body, /^\[Shortened: [\d,]+ characters are not shown\. Review the full request on the desktop\.\]/);
  assert.equal(await run({ kind: "decide", id: chat.id, action: action.id, choice: "deny" }), true);
  assert.deepEqual(calls, [["turn", "r", false, "deny"]]);
});
test("Allow All in this Chat stays with a background project's chat", async () => {
  const source = await readFile(new URL("../stores/agents.ts", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("    setAllowAllApprovals: (enabled, target) => {"), source.indexOf("    setThinking: (level, target)"));
  const js = ts.transpileModule("const store = {" + body + "};", { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const sessions = { open: { chat: {} }, other: { chat: {} } };
  const saved = [], synced = [];
  const mocks = {
    get: () => ({ project: "open", active: { agent: "Agent", name: "chat" }, states: sessions.open }),
    sameProject: (a, b) => a === b, sessionKey: () => "chat", ensureState: () => "chat", sessionsFor: (p) => sessions[p],
    patchSession: (key, patch) => Object.assign(sessions.open[key], patch()),
    patchOwnedSession: (p, key, patch) => Object.assign(sessions[p][key], patch()),
    saveChatOptions: (p) => saved.push(p), syncAllowAllChat: (p) => synced.push(p), allowAllTurns: new Set(),
  };
  const allow = new Function(...Object.keys(mocks), js + "\nreturn store.setAllowAllApprovals;")(...Object.values(mocks));
  allow(true, { agent: "Agent", session: "chat", project: "other" });
  assert.deepEqual(sessions, { open: { chat: {} }, other: { chat: { allowAllApprovals: true } } });
  allow(true, { agent: "Agent", session: "chat", project: "open" });
  assert.equal(sessions.open.chat.allowAllApprovals, true);
  assert.deepEqual([saved, synced], [["other", "open"], ["other", "open"]]);
});
test("Ask AI reviews a pending approval without deciding it", async () => {
  const { run, chat } = await setup();
  assert.equal(chat.actions[0].reason, "Custom Rule: deploy");
  assert.equal((await run()).approvalAsk?.model, "review-model");
  assert.equal(await run({ kind: "askApproval", id: chat.id, action: chat.actions[0].id, model: "review-model" }), true);
  let catalog = await run();
  for (let i = 0; i < 20 && !catalog.reviews?.receipt; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    catalog = await run();
  }
  assert.equal(catalog.reviews?.receipt, "Verdict: Safe");
  assert.equal(catalog.chats.find((c) => c.id === chat.id)?.actions[0]?.kind, "approval");
  assert.equal(await run({ kind: "askApproval", id: chat.id, action: chat.actions[0].id }, { ...access, decide: false }), false);
});
test("mobile queue submission uses the shared record and still requires send access", async () => {
  const { state, run, catalog, calls, chat } = await setup();
  state.projectSessions = () => ({ "": { recordId: "rectwo", running: { turnId: "live" }, queue: [] } });
  const request = { kind: "send", id: chat.id, segment: chat.segment, queue: true, text: "Follow up" };
  assert.equal(catalog.canQueue, true);
  assert.equal(await run(request, { ...access, send: false }), false);
  assert.equal(await run({ ...request, segment: "stale" }), false);
  assert.equal(calls.length, 0);
  assert.equal(await run(request), true);
  assert.deepEqual(calls[0].slice(0, 5), ["two", "Agent", "chat", "rectwo", "Follow up"]);
  assert.equal(calls[0].at(-1), true);
});
test("catalog publishes queued messages from the live session", async () => {
  const { state, run, catalog } = await setup();
  const chat = catalog.chats.find((c) => c.project === catalog.projects[0].id);
  assert.equal(chat.queue, undefined);
  state.projectSessions = () => ({
    "": {
      recordId: "recone",
      running: { turnId: "turn", cancelling: false },
      queue: [
        { turnId: "q1", text: "Follow up on the failing test", media: [] },
        { turnId: "q2", text: "", media: [{ name: "notes.md" }] },
      ],
    },
  });
  const next = await run();
  const updated = next.chats.find((c) => c.id === chat.id);
  assert.deepEqual(updated.queue, [
    { id: "q1", provider: null, text: "Follow up on the failing test" },
    { id: "q2", provider: null, text: "notes.md" },
  ]);
  state.projectSessions = () => ({
    "": { recordId: "other", queue: [{ turnId: "q3", text: "Stale queue", media: [] }] },
  });
  assert.equal((await run()).chats.find((c) => c.id === chat.id).queue, undefined);
});
test("queued provider changes require a live turn, enabled provider and switch access", async () => {
  const { state, run, catalog, calls } = await setup();
  const chat = catalog.chats.find(c => c.project === catalog.projects[1].id);
  state.runtime.builtinAgents.push("Other");
  state.projectSessions = path => path === "two" ? { "": {
    recordId: "rectwo", queue: [{ turnId: "q", text: "Continue" }],
  }} : undefined;
  state.configureQueued = (...args) => calls.push(args);
  const cmd = { kind: "queue", id: chat.id, segment: chat.segment, item: "q", action: "provider", provider: "Other" };
  assert.equal(await run(cmd, { ...access, create: false }), false);
  assert.equal(await run(cmd, { ...access, send: false }), false);
  assert.equal(await run({ ...cmd, item: "gone" }), false);
  assert.equal(await run({ ...cmd, provider: "disabled" }), false);
  assert.equal(await run(cmd), true);
  assert.equal(await run({ ...cmd, provider: null }), true);
  assert.deepEqual(calls, ["Other", null].map(provider =>
    ["q", { provider }, { agent: "Agent", session: "chat" }, "two"]));
});
test("queue cancel and send now require send access and the live queued turn", async () => {
  const { state, run, catalog, calls } = await setup();
  const chat = catalog.chats.find((c) => c.project === catalog.projects[1].id);
  const live = {
    recordId: "rectwo",
    running: { turnId: "turn", cancelling: false },
    queue: [{ turnId: "q1", text: "Follow up", media: [] }, { turnId: "q2", text: "Then summarize", media: [] }],
  };
  state.projectSessions = (path) => path === "two" ? { "": live } : undefined;
  state.removeQueued = (...args) => calls.push(["cancel", ...args]);
  state.sendQueuedNow = (...args) => calls.push(["send", ...args]);
  const cancel = { kind: "queue", id: chat.id, segment: chat.segment, item: "q1", action: "cancel" };
  const send = { kind: "queue", id: chat.id, segment: chat.segment, item: "q2", action: "send" };
  assert.equal(await run(cancel, { ...access, send: false }), false);
  assert.equal(await run({ ...cancel, segment: "old" }), false);
  assert.equal(await run({ ...cancel, item: "missing" }), false);
  live.recordId = "other";
  assert.equal(await run(cancel), false);
  live.recordId = "rectwo";
  assert.equal(await run(cancel), true);
  assert.equal(await run(send), true);
  assert.deepEqual(calls, [
    ["cancel", "q1", { agent: "Agent", session: "chat" }, "two"],
    ["send", "q2", { agent: "Agent", session: "chat" }, "two"],
  ]);
});
test("old AI grants cannot expose or operate on non-project chats", async () => {
  const { calls, run, catalog } = await setup();
  assert.ok(catalog.chats.every(chat => chat.project));
  const legacy = cmd => run(cmd, access, undefined, {projects:"all", ai:true});
  assert.equal((await legacy()).chats.some(chat => chat.id === "existing"), false);
  assert.equal(await legacy({kind:"create",project:"",agent:"AI Chat",text:"hello"}), false);
  assert.equal(await legacy({kind:"send",id:"existing",text:"continue"}), false);
  assert.equal(await legacy({kind:"read",id:"existing",limit:60}), false);
  assert.deepEqual(calls, []);
});


test("running chats keep catalog order until status changes", async () => {
  const { state, client, desktopBridge } = await setup();
  const stamps = { one: "2026-01-01T00:00:00.000Z", two: "2026-01-02T00:00:00.000Z" };
  client.agentSessions = async (path) => path === "three" ? [] : [{
    name: "chat", recordId: "rec" + path, cwd: path + "/fix", lastUsedAt: stamps[path],
  }];
  const running = (path) => ({ "": { recordId: "rec" + path, running: { turnId: "turn", cancelling: false } } });
  state.projectSessions = (path) => path === "one" || path === "two" ? running(path) : undefined;
  const bridge = desktopBridge();
  const run = () => bridge(access, () => true);
  const first = await run();
  const order = first.chats.map((chat) => chat.id);
  const updated = Object.fromEntries(first.chats.map((chat) => [chat.id, chat.updated]));
  assert.deepEqual(first.chats.map((chat) => chat.status), ["running", "running"]);
  assert.equal(first.chats[0].updated, Date.parse(stamps.two));
  assert.equal(first.chats[1].updated, Date.parse(stamps.one));
  stamps.one = "2026-01-04T00:00:00.000Z";
  stamps.two = "2026-01-03T00:00:00.000Z";
  const second = await run();
  assert.deepEqual(second.chats.map((chat) => chat.id), order);
  for (const chat of second.chats) assert.equal(chat.updated, updated[chat.id]);
  state.projectSessions = (path) => path === "two" ? running(path) : undefined;
  const third = await run();
  const finished = third.chats.find((chat) => chat.project === first.projects[0].id);
  const still = third.chats.find((chat) => chat.project === first.projects[1].id);
  assert.equal(finished.status, "idle");
  assert.ok(finished.updated > updated[finished.id]);
  assert.equal(still.status, "running");
  assert.equal(still.updated, updated[still.id]);
  assert.equal(third.chats[0].id, finished.id);
});
test("reading a finished unseen chat marks it viewed", async () => {
  const { state, run, chat } = await setup();
  const key = "two\0Agent\0chat";
  state.activity[key] = { activity: { kind: "done", label: "Done", detail: null }, seen: false };
  assert.equal((await run()).chats.find((row) => row.id === chat.id).status, "attention");
  assert.equal(await run({ kind: "read", id: chat.id, limit: 60 }), true);
  assert.equal(state.activity[key].seen, true);
  assert.equal((await run()).chats.find((row) => row.id === chat.id).status, "done");
  state.activity[key] = { activity: { kind: "failure", label: "Failure", detail: "Build exited" }, seen: true };
  assert.equal(await run({ kind: "read", id: chat.id, limit: 60 }), true);
  assert.equal((await run()).chats.find((row) => row.id === chat.id).status, "failure");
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


test("Connect auto-starts a saved relay, keeps independent approvals and stays running when hidden", async () => {
  const source = await readFile(new URL("../../components/Panels/ConnectPanel/ConnectPanel.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }});
  const storage = new Map([
    ["relay.origin", "https://relay.test"],
    ["relay.devices", JSON.stringify([{key:"paired"}, {key:"linked",link:"old"}])],
    ["connect.sharing.v2", JSON.stringify({thread:"projects"})],
  ]);
  const slots = [], controls = new Map(), starts = [], toasts = [];
  const computers = { devices: [], device(id) { return this.devices.find(d => d.id === id); } };
  let i, sharing, phase, stops=0, computerStarts=0, computerStops=0;
  const layout = [];
  const state = {ready:false,status:"Connecting…",connected:[]};
  const client = {};
  function jsx(type, props) {
    if (props.id) controls.set(props.id, props);
    if (props.setOrigin) controls.set("settings", props);
    if (props.select && "mobilePairing" in props) controls.set("computers", props);
    if (props.device && props.back) controls.set("detail", props);
    if (props.relay?.client && props.render) sharing = props.relay;
    return props;
  }
  const mocks = {
    react: {
      useLayoutEffect(fn, deps) {
        const key = i++, previous = slots[key];
        if (!previous || deps.some((value, j) => value !== previous[j])) layout.push(fn);
        slots[key] = deps;
      },
      useEffect(fn, deps) {
        const key = i++, old = slots[key];
        if (old && deps.every((value, j) => value === old.deps[j])) return;
        old?.cleanup?.();
        slots[key] = { deps, cleanup: fn() };
      },
      useRef(value) { return slots[i++] ??= { current: value }; },
      useMemo(fn) { return fn(); },
      useState(value) {
        const key = i++;
        if (!(key in slots)) slots[key] = value;
        return [slots[key], next => { slots[key] = typeof next === "function" ? next(slots[key]) : next; }];
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-dom": { createPortal: view => view },
    "@tauri-apps/api/window": { getCurrentWindow: () => ({ label: "main" }) },
    "@/lib/cn": { cn: () => "" },
    "@/lib/stores/relay-status": { useRelayStatus: { setState: status => { phase = status.phase; } } },
    "@/lib/stores/toasts": { showToast: toast => toasts.push(toast), dismissToast() {} },
    "../../../../../companion/src/lib/relay": {
      identity: async () => ({id:"desktop"}),
      relayClient(config) {
        starts.push(config);
        return {client, stopRelay(){stops++;}, state};
      },
    },
    "@/lib/stores/remote-computers": {
      exchange: computers,
      useComputers: read => read({hasDevices: !!computers.devices.length}),
      connectComputers(origin, self) {
        assert.equal(origin, "https://relay.test");
        assert.equal(self.id, "desktop");
        computerStarts++;
        return () => computerStops++;
      },
    },
    "./NotificationTest": { useNotificationTest: () => ({}) },
    "./SharingControls": { connectSources: () => ({}) },
  };
  const exports = {};
  let visible = true;
  const sidebar={dataset:{connectPanel:"sidebar"},getClientRects:()=>[{}],appendChild(){}};
  const editor={dataset:{connectPanel:"editor"},getClientRects:()=>[{}]};
  const hosts=[sidebar];
  let focused;
  const root={
    addEventListener(){},
    querySelector: selector => ({focus(){focused=selector;}}),
  };
  let locate;
  const document = {createElement:()=>root,querySelectorAll: () => visible ? hosts : []};
  const window = {addEventListener(name,fn){if(name==="connect-panel")locate=fn;}, removeEventListener(){}};
  const localStorage = {getItem:key=>storage.get(key), setItem:(key,value)=>storage.set(key,value)};
  new Function("require","exports","localStorage","document","window",outputText)(
    name=>mocks[name] ?? {},exports,localStorage,document,window);
  function render() {
    i=0; sharing=undefined; controls.clear();
    exports.ConnectRuntime();
    for (const effect of layout.splice(0)) effect();
  }
  render();
  assert.equal(starts.length,0);
  await new Promise(resolve=>setImmediate(resolve));
  render();
  assert.equal(starts.length,1);
  render();
  assert.equal(phase,"connecting");
  assert.equal(toasts.length,0);
  assert.equal(controls.get("settings").open,false);
  assert.ok(!controls.has("connect-quick-start"));
  assert.ok(!controls.has("connect-mode-direct") && !controls.has("connect-start"));
  Object.assign(state,{ready:true,status:"Connected to relay"});
  render();
  render();
  assert.equal(phase,"connected");
  assert.deepEqual(toasts.map(t=>[t.tone,t.message]),[["success","Connected to Relay!"]]);
  assert.equal(starts.length,1);
  assert.deepEqual(starts[0].phones,[{key:"paired"}]);
  assert.equal(starts[0].computers, computers);
  assert.equal(computerStarts, 1);
  assert.equal(starts[0].origin,"https://relay.test");
  assert.equal(sharing.grant.thread,"projects");
  assert.ok(controls.has("connect-invite"));
  const device = {id:"office"};
  computers.devices.push(device);
  root.scrollTop=85;
  controls.get("computers").select(device, {isConnected:true,focus(){focused="office";}});
  render();
  assert.equal(root.scrollTop,0);
  assert.equal(focused,"#computer-back");
  assert.equal(controls.get("connect-controls").hidden,true);
  assert.equal(controls.get("detail").device,device);
  computers.devices.unshift({id:"second"});
  render();
  assert.equal(controls.get("detail").device,device);
  controls.get("detail").back();
  render();
  assert.equal(root.scrollTop,85);
  assert.equal(focused,"office");
  assert.equal(controls.get("connect-controls").hidden,false);
  assert.ok(!controls.has("detail"));
  controls.get("computers").select(device, {});
  render();
  computers.devices.length=0;
  render();
  assert.equal(focused,"#connect-computers-title");
  assert.equal(controls.get("connect-controls").hidden,false);
  assert.ok(!controls.has("detail"));
  const toggle = () => controls.get("connect-settings-toggle");
  assert.deepEqual(controls.get("connect-header").children.slice(-2).map(child => child.id),
    ["connect-quick-stop", "connect-settings-toggle"]);
  assert.equal(toggle()["aria-expanded"], false);
  for (const open of [true, false]) {
    toggle().onClick();
    render();
    assert.equal(toggle()["aria-expanded"], open);
    assert.equal(controls.get("settings").open, open);
    assert.equal(controls.get("connect-controls").children[1], controls.get("settings"));
  }
  hosts.push(editor);
  locate();
  assert.equal(slots[0],editor);
  root.parentElement=editor;
  locate(new CustomEvent("connect-panel",{detail:sidebar}));
  assert.equal(slots[0],sidebar);
  root.parentElement=sidebar;
  locate();
  assert.equal(slots[0],sidebar);
  locate(new CustomEvent("connect-panel",{detail:editor}));
  assert.equal(slots[0],editor);
  hosts.pop();
  locate();
  assert.equal(slots[0],sidebar);
  visible=false;
  locate();
  render();
  assert.equal(sharing.client,client);
  visible=true;
  locate();
  render();
  assert.equal(controls.get("settings").running,true);
  assert.equal(stops,0);
  Object.assign(state,{ready:false,status:"Relay offline. Reconnecting…"});
  render();
  assert.equal(phase,"reconnecting");
  assert.equal(toasts.length,1);
  Object.assign(state,{ready:true,status:"Connected to relay"});
  render();
  assert.equal(toasts.length,2);
  controls.get("settings").stop();
  assert.equal(stops,1);
  render();
  assert.equal(sharing,undefined);
  assert.equal(phase,"stopped");
  assert.equal(computerStops,1);
  assert.equal(starts.length,1);
  controls.get("connect-quick-start").onClick();
  assert.equal(starts.length,2);

  // A fresh profile should still land in setup without creating a transport.
  storage.clear();
  slots.length=0;
  render();
  await new Promise(resolve=>setImmediate(resolve));
  render();
  assert.equal(phase,"setup");
  assert.equal(controls.get("settings").open,true);
  assert.equal(starts.length,2);
});

async function panelFixture(name, fetchMock, history = []) {
  const source = await readFile(new URL("../../components/Panels/ConnectPanel/" + name + ".tsx", import.meta.url), "utf8");
  const {outputText} = ts.transpileModule(source, {compilerOptions:{
    jsx:ts.JsxEmit.ReactJSX, module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022,
  }});
  const slots=[], controls=new Map(), exports={};
  let index=0;
  function jsx(type, props) {
    const element = { ...props, tag: type };
    if (props.id) controls.set(props.id, element);
    return element;
  }
  const mocks={
    react:{
      useState(value) {
        const i=index++;
        if (!(i in slots)) slots[i]=value;
        return [slots[i], next=>{ slots[i]=typeof next==="function" ? next(slots[i]) : next; }];
      },
      useRef(value) { return slots[index++] ??= {current:value}; },
      useEffect(effect, dependencies) {
        if (name !== "NotificationTest") return;
        const slot=index++;
        const last=slots[slot];
        if (last && dependencies.every((value,i)=>Object.is(value,last.dependencies[i]))) return;
        last?.cleanup?.();
        slots[slot]={dependencies,cleanup:effect()};
      },
      useMemo:fn=>fn(),
    },
    "react/jsx-runtime":{jsx, jsxs:jsx},
    "@/lib/cn":{cn:()=>""},
    "./qr":{qrPath:()=>"path",qrSize:()=>49},
    "@/lib/remote/protocol": await load("../remote/protocol.ts"),
    "@/lib/stores/remote-computers":{
      useComputers() {}, connectionLabel: () => "Offline",
      exchange:{ available:true, devices:[], history, links: new Map(), update: (device, patch) => Object.assign(device,patch) },
    },
  };
  new Function("require","exports","requestAnimationFrame","setTimeout","fetch","document",outputText)(
    key=>mocks[key] ?? {}, exports, ()=>{}, ()=>0, fetchMock, {getElementById:()=>null});
  return props=>{
    index=0;
    controls.clear();
    if (name === "NotificationTest") controls.set("notification", exports.useNotificationTest(props.relay, props.phones));
    else exports[name](props);
    return controls;
  };
}

test("execution picker permits any project without waiting on Git and excludes sibling repos", async () => {
  const source = await readFile(new URL("../../components/Agent/RemoteConversation.tsx", import.meta.url), "utf8");
  const js = ts.transpileModule(source, {compilerOptions:{
    jsx:ts.JsxEmit.ReactJSX, module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022,
  }}).outputText;
  const requests = new Map(), controls = new Map(), api = {};
  const jsx = (tag,props) => { if (props.id) controls.set(props.id,props); return props; };
  let result, cleanup, current;
  const device = {owner:"peer",id:"agent",name:"Agent",rules:{sendPrompt:"allow"}};
  const devices = [device];
  const mocks = {
    react:{
      useState:()=>[result,value=>{result=value;}],
      useEffect(effect,[project]) {
        if (current === project) return;
        current=project;
        cleanup?.();
        cleanup=effect();
      },
    },
    "react/jsx-runtime":{jsx,jsxs:jsx},
    "@/lib/git-client":{projectGitAccess:project=>new Promise(resolve=>requests.set(project,resolve))},
    "@/lib/remote/protocol":await load("../remote/protocol.ts"),
    "@/lib/stores/remote-computers":{useComputers(){},exchange:{
      devices,links:new Map([["agent",{}]]),readiness:new Map(),
    }},
  };
  new Function("require","exports","window",js)(name=>mocks[name]??{},api,new EventTarget());
  function render(project,repos,value = "") {
    controls.clear();
    api.ExecutionComputerPicker({id:"picker",project,repos,value});
    return controls.get("picker");
  }
  const local = render("folder");
  assert.equal(controls.get("picker-local").children,"This computer (local)");
  assert.match(local.className, /\bjustify-self-start\b/);
  const {links} = mocks["@/lib/stores/remote-computers"].exchange;
  links.delete("agent");
  render("folder");
  assert.equal(controls.get("picker-agent").disabled,true);
  assert.equal(render("folder", [], "agent").value,"agent");
  assert.equal(controls.get("picker-local").disabled,undefined);
  links.set("agent",{});
  render("folder");
  assert.equal(controls.get("picker-agent").disabled,false);
  devices.pop();
  assert.equal(render("folder").disabled,true);
  assert.equal(render("folder", [], "agent").disabled,false);
  assert.ok(controls.has("picker-unavailable"));
  devices.push(device);
  for(const folder of ["folder","local","shared"]) {
    assert.equal(typeof render(folder).onValueChange,"function");
    assert.ok(controls.has("picker-agents"));
  }
  assert.equal(requests.size,0);
  const {connectedRepositories} = await load("../remote/protocol.ts");
  assert.deepEqual(connectedRepositories("C:/Parent/", ["C:/Parent","c:/parent/repos/sub","C:/Parent/repos/sub","C:/Parent/../Other","C:/Parent2/unrelated"]),["c:/parent/repos/sub"]);
  assert.deepEqual(connectedRepositories("/work", ["/WORK/sub","/work/child","/work/../sibling"]),["/work/child"]);
  assert.equal(typeof render("parent",["parent/nested"]).onValueChange,"function");
  cleanup?.();
});

test("a Controller can enter an Agent invitation when desktop hosting is unavailable",async()=>{
  const render = await panelFixture("ComputersView");
  const props = {relay:{state:{ready:false,hostingRejected:true}},controllerOnly:true,mobilePairing:false};
  const controls = render(props);
  assert.equal(controls.get("computer-role-1").disabled,true);
  assert.equal(controls.has("computer-invite"),false);
  controls.get("computer-code").onChange({target:{value:"123 456 789"}});
  render(props);
  assert.equal(controls.get("computer-join").disabled,false);
  render({...props,controllerOnly:false});
  assert.equal(controls.has("computer-join"),false);
  assert.ok(controls.has("computer-offline"));
});

test("computer pairing shows one role at a time and preserves a partly entered code", async () => {
  const render = await panelFixture("ComputersView");
  const props = {relay:{state:{ready:true}},mobilePairing:false};
  const controls = render(props);
  assert.equal(controls.has("computer-invite"),false);
  assert.equal(controls.get("computer-join").disabled,true);
  controls.get("computer-code").onChange({target:{value:"123 456-789"}});
  controls.get("computer-role-1").onClick();
  render(props);
  assert.equal(controls.has("computer-invite"),true);
  assert.equal(controls.has("computer-code"),false);
  controls.get("computer-role-0").onClick();
  render(props);
  assert.equal(controls.get("computer-code").value,"123456789");
  assert.equal(controls.get("computer-join").disabled,false);
  render({...props,mobilePairing:true});
  assert.equal(controls.get("computer-join").disabled,true);
});

test("Git approval drafts preserve legacy grants until saved and require fresh sync permission", async () => {
  const render = await panelFixture("ComputerDetails");
  const device = { id:"local", name:"Controller", owner:"", rules:{receivePrompt:"allow",sendResponse:"allow"},
    inbox:"inbox", provider:"codex", project:"approved", remoteUrl:"https://github.com/CHE-11/ce-ade.git",
    sync:true, check:"check", additionalChecks:["other"], commit:true, push:true };
  const props = {device,ready:true};
  const controls = render(props);
  controls.get("computer-page-Workspace").onClick();
  render(props);
  const enter = (key, value) => {
    controls.get("computer-" + key).onChange({target:{value}});
    render(props);
  };
  const save = () => { controls.get("computer-git-save").onClick(); render(props); };
  assert.equal(controls.get("computer-scope").value,"repository");
  assert.equal(controls.get("computer-origin").value,device.remoteUrl);
  enter("scope","owner");
  for (const invalid of ["*", "CHE-11/ce-ade", "https://github.com.evil/CHE-11/*", "a,b"]) {
    enter("origin",invalid);
    assert.equal(controls.get("computer-git-save").disabled,true);
  }
  assert.equal(device.sync,true);
  assert.equal(controls.get("computer-sync").disabled,true);
  enter("origin","github.com/CHE-11/*");
  save();
  assert.deepEqual(device.githubOwners,["CHE-11"]);
  assert.equal(device.remoteUrl,undefined);
  assert.deepEqual([device.sync,device.check,device.additionalChecks,device.commit,device.push],[false,"",[],false,false]);
  assert.equal(controls.get("computer-sync").disabled,false);
  enter("scope","owners");
  for (const invalid of ["CHE-11", "CHE-11,che-11", "CHE-11,", "CHE-11, *"]) {
    enter("origin",invalid);
    assert.equal(controls.get("computer-git-save").disabled,true);
  }
  enter("origin","CHE-11, MyOrganisation");
  save();
  assert.deepEqual(device.githubOwners,["CHE-11","MyOrganisation"]);
  enter("scope","repository");
  enter("origin","github.com/CHE-11/*");
  assert.equal(controls.get("computer-git-save").disabled,true);
  enter("origin","github.com/CHE-11/ce-ade");
  save();
  assert.equal(device.remoteUrl,"https://github.com/CHE-11/ce-ade");
  assert.equal(device.githubOwners,undefined);
});

test("computer details keep access scoped to the role, guide setup and separate revocation from Back", async () => {
  const {denied} = await load("../remote/protocol.ts");
  const history = [{state:"approval"}];
  const render = await panelFixture("ComputerDetails", undefined, history);
  const device = {id:"local", name:"Office", owner:"", rules:{...denied}, lastSeen:1, inbox:"", provider:""};
  const visits = [];
  const props = {device, ready:true, back:review=>visits.push(review)};
  const controls = render(props);
  assert.equal(controls.get("computer-preset").value,"Deny all");
  assert.ok(!controls.has("computer-page-Workspace"));
  assert.ok(controls.has("computer-receivePrompt") && !controls.has("computer-sendPrompt"));
  controls.get("computer-preset").onValueChange("Chats and replies");
  render(props);
  assert.deepEqual(device.rules,{...denied,receivePrompt:"allow",sendResponse:"allow"});
  assert.ok(controls.has("computer-reply-hint"));
  controls.get("computer-workspace-link").onClick();
  render(props);
  assert.ok(controls.has("computer-inbox") && controls.has("computer-provider"));
  assert.equal(controls.get("computer-activity").checked,false);
  assert.equal(controls.get("computer-sync").checked,false);
  assert.equal(controls.get("computer-sync").disabled,true);
  assert.ok(!controls.has("computer-preset"));
  controls.get("computer-page-Connection").onClick();
  render(props);
  assert.ok(!controls.has("computer-forget") && controls.has("computer-waiting"));
  controls.get("computer-revoke").onClick();
  render(props);
  assert.ok(controls.has("computer-forget"));
  const escape = () => controls.get("computer-detail").onKeyDown({key:"Escape",nativeEvent:{},stopPropagation(){}});
  escape();
  render(props);
  assert.ok(!controls.has("computer-forget"));
  assert.deepEqual(visits,[]);
  escape();
  controls.get("computer-review").onClick();
  assert.deepEqual(visits,[undefined,true]);
});

test("only trusted text skips review and readiness never grants permission", async () => {
  const {directText, denied, packet, chatBlock} = await load("../remote/protocol.ts");
  const local = {...denied,sendPrompt:"allow",receiveResponse:"allow"};
  const agent = {kind:"readiness",chats:"allow",replies:"allow",files:"allow"};
  assert.equal(packet(agent),true);
  assert.equal(packet({...agent,project:"private"}),false);
  assert.equal(packet({...agent,chats:"unknown"}),false);
  assert.equal(directText(local,agent,false),true);
  assert.equal(directText(local,agent,true),false);
  assert.equal(directText(local,undefined,false),false);
  assert.equal(directText(denied,agent,false),false);
  for (const key of ["sendPrompt","receiveResponse"]) {
    assert.equal(directText({...local,[key]:"ask"},agent,false),false);
  }
  for (const key of ["chats","replies"]) {
    assert.equal(directText(local,{...agent,[key]:"ask"},false),false);
  }
  for (const chats of ["deny","inbox","provider"]) {
    assert.ok(chatBlock({...agent,chats}));
    assert.equal(directText(local,{...agent,chats},false),false);
  }
});

test("Inbox and activity groups transfers in an initially open disclosure only when history exists", async () => {
  const history = [];
  const render = await panelFixture("ComputersView", undefined, history);
  assert.equal(render({}).has("computer-history"), false);
  history.push({ peer: "desktop", id: "one" }, { peer: "desktop", id: "two" });
  const section = render({}).get("computer-history");
  assert.equal(section?.tag, "details");
  assert.equal(section.open, true);
  const [summary, rows] = section.children;
  assert.equal(summary.tag, "summary");
  assert.deepEqual(rows.map(row => row.item), history);
});

test("Stop relay cancels form activation before switching to Connect",async()=>{
  const render=await panelFixture("RelaySettings");
  const actions=[];
  const controls=render({open:true,running:true,stop:()=>actions.push("stop")});
  controls.get("connect-relay-stop").onClick({preventDefault:()=>actions.push("prevent")});
  assert.deepEqual(actions,["prevent","stop"]);
  assert.equal(render({open:true,running:false}).get("connect-relay-start").type,"submit");
});

test("relay diagnostics reject failures and discard delayed results after changing endpoints",async()=>{
  let resolve;
  const render=await panelFixture("RelaySettings",()=>new Promise(done=>{resolve=done;}));
  const props={open:true,origin:"https://relay.test",setOrigin:value=>{props.origin=value;}};
  const start=()=>render(props).get("connect-test-relay").onClick();
  const first=start();
  assert.equal(render(props).get("connect-test-relay").disabled,true);
  render(props).get("connect-relay-server").onChange({target:{value:"https://another.test"}});
  resolve({ok:true,text:async()=>"ok"});
  await first;
  assert.ok(!render(props).has("connect-latency"));
  const second=start();
  resolve({ok:false});
  await second;
  assert.match(render(props).get("connect-health-result").children,/Check/);
  const last=start();
  resolve({ok:true,text:async()=>"ok"});
  await last;
  assert.ok(render(props).has("connect-latency"));
});

test("pairing expires visibly and an incoming match takes precedence over the invitation",async()=>{
  const render=await panelFixture("PairDevice");
  const state={offer:{code:"123456789",expires:Date.now()+60000,link:"fixture"}};
  const actions=[];
  const props={relay:{state,reject:()=>actions.push("reject")},close:()=>{},approve:()=>actions.push("approve"),
    refresh:()=>actions.push("refresh"),access:"Read only"};
  assert.ok(render(props).has("connect-qr"));
  state.offer.expires=0;
  assert.ok(render(props).has("connect-expired"));
  render(props).get("connect-refresh").onClick();
  state.match="0123abcd";
  assert.ok(!render(props).has("connect-qr"));
  assert.match(render(props).get("connect-approval-access").children.join(""),/Read only/);
  render(props).get("connect-approve").onClick();
  render(props).get("connect-reject").onClick();
  assert.deepEqual(actions,["refresh","approve","reject"]);
});

test("device actions keep disconnect separate from confirmed single and bulk revocation", async()=>{
  const render=await panelFixture("DeviceList");
  const calls=[];
  const props={phones:[{key:"a",name:"A",lastSeen:10},{key:"b",name:"B",lastSeen:5}],
    visible:true,connected:["b"],revoke:key=>calls.push(key)};
  const click=id=>render(props).get(id).onClick({currentTarget:{getBoundingClientRect:()=>({left:0,bottom:10})}});
  const ids=[...render(props).keys()];
  assert.ok(ids.indexOf("connect-device-1") < ids.indexOf("connect-device-0"));
  click("connect-device-actions-0");
  assert.ok(!render(props).has("connect-disconnect"));
  click("connect-revoke");
  assert.deepEqual(calls,[]);
  render(props).get("connect-confirm").onClose();
  click("connect-device-actions-1");
  assert.ok(render(props).has("connect-disconnect"));
  click("connect-revoke");
  render(props).get("connect-confirm").onConfirm();
  click("connect-manage");
  click("connect-revoke-all");
  assert.deepEqual(calls,["b"]);
  render(props).get("connect-confirm").onConfirm();
  assert.deepEqual(calls,["b",undefined]);
});

test("rename can be cancelled with Escape, saved after sorting, or disconnected without revoking",async()=>{
  const render=await panelFixture("DeviceList");
  const calls=[];
  const props={visible:true,phones:[{key:"a",name:"A",lastSeen:1},{key:"b",name:"B",lastSeen:2}],
    connected:["a"],rename:(key,name)=>calls.push(["rename",key,name]),disconnect:key=>calls.push(["disconnect",key])};
  const click=id=>render(props).get(id).onClick({currentTarget:{getBoundingClientRect:()=>({left:0,bottom:10})}});
  click("connect-device-actions-0");
  click("connect-rename");
  render(props).get("connect-device-0-rename").onKeyDown({key:"Escape",stopPropagation(){}});
  assert.ok(!render(props).has("connect-device-0-input"));
  assert.deepEqual(calls,[]);
  click("connect-device-actions-0");
  click("connect-rename");
  props.connected=["a","b"];
  render(props).get("connect-device-0-input").onChange({target:{value:"  Phone  "}});
  render(props).get("connect-device-0-rename").onSubmit({preventDefault(){}});
  click("connect-device-actions-0");
  click("connect-disconnect");
  assert.deepEqual(calls,[["rename","a","Phone"],["disconnect","a"]]);
});

test("late notification replies cannot follow a device into a new session",async()=>{
  const render=await panelFixture("NotificationTest");
  let finish;
  const props={phones:[{key:"a",name:"Phone"}],relay:{state:{connected:["a"]},
    testNotifications:()=>new Promise(resolve=>{finish=resolve;})}};
  const request=render(props).get("notification").send();
  props.relay.state.connected=[];
  render(props);
  props.relay.state.connected=["a"];
  render(props);
  finish([{key:"a",status:"accepted"}]);
  await request;
  assert.ok(!render(props).has("connect-reply-0"));
  for (const [status,message] of [["unsupported",/unavailable/],["failed",/Failed/],["no reply",/Reconnect/]]) {
    props.relay.testNotifications=async()=>[{key:"a",status}];
    await render(props).get("notification").send();
    assert.match(render(props).get("connect-reply-0").children.join(""),message);
    render(props).get("connect-dismiss-results").onClick();
    assert.ok(!render(props).has("connect-reply-0"));
  }
});

test("alert results distinguish browser acceptance and blocked devices and hide disconnected results", async()=>{
  const render=await panelFixture("NotificationTest");
  const props={phones:[{key:"a",name:"A"},{key:"b",name:"B"}],relay:{state:{connected:[]},
    testNotifications:async()=>[{key:"a",status:"accepted"},{key:"b",status:"blocked"}]}};
  const devices=await panelFixture("DeviceList");
  const menu=()=>devices({...props,visible:true,connected:props.relay.state.connected,
    notification:render(props).get("notification")});
  const open=id=>menu().get(id).onClick({currentTarget:{getBoundingClientRect:()=>({left:0,bottom:10})}});
  const button=()=>menu().get("connect-test-notification");
  assert.equal(button(),undefined);
  open("connect-device-actions-0");
  assert.equal(button(),undefined);
  open("connect-manage");
  assert.equal(button().disabled,true);
  props.relay.state.connected=["a","b"];
  assert.equal(button().disabled,false);
  button().onClick();
  assert.equal(button(),undefined);
  open("connect-manage");
  assert.equal(button().disabled,true);
  await Promise.resolve();
  assert.match(render(props).get("connect-reply-0").children.join(""),/A · Browser accepted/);
  props.relay.state.connected=["b"];
  assert.match(render(props).get("connect-reply-0").children.join(""),/B · Enable notifications/);
  assert.ok(!render(props).has("connect-reply-1"));
});

test("Connect joins old and new layouts once and respects a moved tool", async () => {
  let saved={};
  const layout=await load("../stores/layout.ts",{
    zustand:{create:()=>({})},
    "../sidekick-navigation":{migrateSidekick:value=>value},
    "../workspace-state":{readState:()=>saved},
  });
  const fresh=layout.savedLayout();
  assert.deepEqual(fresh.left.order.slice(-1),["connect"]);
  saved={left:{order:["projects","companion"],topCount:1},right:{order:["search"],topCount:1}};
  assert.deepEqual(layout.savedLayout().left.order.slice(-1),["connect"]);
  assert.equal(layout.savedLayout().left.order.includes("companion"),false);
  saved.bottomTools=["connect"];
  const moved=layout.savedLayout();
  assert.equal(moved.left.order.includes("connect"),false);
  assert.equal(moved.bottomTools.filter(tool=>tool==="connect").length,1);
});

test("camera fallback reads both Connect QR sizes", async () => {
  const {qrPath, qrSize} = await load("../../components/Panels/ConnectPanel/qr.ts");
  const {readConnectFrame} = await load("../../../../companion/src/lib/invitation.ts");
  const token = "01234567-89ab-4def-8012-3456789abcde";
  for (const origin of ["https://relay.test", "https://" + "abc.".repeat(28) + "test"]) {
    const url = origin + "/#pair=" + token;
    const width = qrSize(url) * 6;
    const data = new Uint8ClampedArray(width * width * 4).fill(255);
    for (const [, x, y] of qrPath(url).matchAll(/M(\d+) (\d+)h/g)) {
      for (let i = 0; i < 6; i++) {
        const start = ((Number(y) * 6 + i) * width + Number(x) * 6) * 4;
        data.fill(0, start, start + 24);
      }
    }
    const value = readConnectFrame({ width, height: width, data });
    assert.equal(value, url);
  }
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

test("Companion creates a project in the configured default folder and exposes it in the catalog", async () => {
  const { run, calls, settingsObj } = await setup();
  // Without defaultProjectsFolder configured, canCreateProject is omitted and creation is rejected.
  const before = await run();
  assert.equal(before.canCreateProject, undefined);
  assert.equal(await run({ kind: "createProject", name: "mobile-app" }), false);

  // Configure defaultProjectsFolder: now allowed when sharing all projects with create+send.
  settingsObj.defaultProjectsFolder = "/repos";
  const ready = await run();
  assert.equal(ready.canCreateProject, true);
  // Restricted scope or missing permission rejects creation.
  assert.equal((await run(undefined, access, () => true, { projects: ["a"] })).canCreateProject, undefined);
  assert.equal(await run({ kind: "createProject", name: "mobile-app" }, access, () => true, { projects: ["a"] }), false);
  assert.equal(await run({ kind: "createProject", name: "mobile-app" }, { ...access, create: false }), false);
  // Invalid name is rejected with an error result.
  assert.equal(await run({ kind: "createProject", name: "../bad" }), false);
  const afterBad = await run();
  assert.match(afterBad.results.receipt, /^error:/);

  // Valid creation succeeds and adds the project to the catalog.
  assert.equal(await run({ kind: "createProject", name: "mobile-app" }), true);
  assert.deepEqual(calls.at(-1), ["createProject", "/repos", "mobile-app"]);
  const after = await run();
  const created = after.projects.find((p) => p.name === "mobile-app");
  assert.ok(created);
  assert.equal(after.results.receipt, created.id);
});
