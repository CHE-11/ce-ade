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
