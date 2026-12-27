import { registerHooks } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import { priceChat } from "./chat-cost.ts";

const quote = {id:"model", inputPerMillion:2, outputPerMillion:10, cacheReadPerMillion:0.25, cacheWritePerMillion:3};
const turn = {model:quote.id, cost:null, usage:{input:1_000_000, output:100_000, cachedRead:800_000, thought:50_000}};

test("cached input and reasoning in Codex totals are charged just once", () => {
  const priced = priceChat("codex", [turn], null, [quote]);
  assert.deepEqual(priced.breakdown, {input:0.4, read:0.2, write:0, output:1});
  assert.equal(priced.total.amount, 1.6);
  assert.equal(priced.turns[0].cost.estimated, true);
  assert.equal(turn.cost, null);
});

test("separate read, write and reasoning counts use each turn's model", () => {
  const usage = {...turn.usage, cachedWrite:100_000, total:2_050_000};
  const next = { ...quote, id:"next", cacheReadPerMillion:0, outputPerMillion:2 };
  const priced = priceChat("claude", [{...turn,usage}, {...turn,model:"next"}], null, [quote,next]);
  assert.equal(priced.turns[0].cost.amount, 4);
  assert.equal(priced.turns[1].cost.amount, 2.2);
  assert.equal(priced.total.amount, 6.2);
});

test("reported amounts including zero take precedence and currencies stay separate", () => {
  const zero = {currency:"USD", amount:0};
  const paid = {...turn,cost:{currency:"EUR",amount:2}};
  assert.equal(priceChat("codex", [turn], zero, [quote]).total, zero);
  assert.equal(priceChat("codex", [{...turn,cost:zero}], null, [quote]).turns[0].cost, zero);
  const mixed = priceChat("codex", [turn,paid], null, [quote]);
  assert.deepEqual(mixed.total, {amount:2,currency:"EUR",estimated:false,partial:true});
});

test("incomplete usage or missing cache rates do not invent a free or full-price turn", () => {
  const unknown = {...turn,model:"unknown"};
  const missing = {...turn, usage:{...turn.usage,output:null}};
  const invalid = {...turn, usage:{...turn.usage,cachedRead:2_000_000}};
  assert.equal(priceChat("codex", [unknown,missing,invalid], null, [quote]).total,null);
  assert.equal(priceChat("codex", [turn], null, [{...quote,cacheReadPerMillion:undefined}]).total,null);
  const priced = priceChat("codex", [turn,unknown], null, [quote]);
  assert.equal(priced.total.partial,true);
  assert.equal(priced.turns[1].cost,null);
});

test("stats totals distinguish missing and zero, reset is isolated by project and session", async t => {
  const original = globalThis.window;
  if (!original) {
    globalThis.window = new EventTarget();
    t.after(() => { delete globalThis.window; });
  }
  const mocks = {
    "./agent-edits": "export const editedPaths=()=>[], toolLocations=()=>[]",
    "./paths": "export const relativeTo=()=>''",
    "../paths": "export const projectKey=x=>x, sameProject=(a,b)=>a===b",
    "./agents": "export const sessionKey=(a,n)=>a+'/'+n",
    "./cheap": "export const totals=()=>{}, useCheap={}",
    "../workspace-state": "const cache=new Map(); export const readState=(k,f)=>cache.get(k)??f,writeState=(k,v)=>cache.set(k,v)",
  };
  const hooks = registerHooks({resolve(name, context, next) {
    if (Object.hasOwn(mocks,name)) return { shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(mocks[name]) };
    return next(name === "../chat-stats" ? name+".ts" : name,context);
  }});
  try {
    const { totalsOf, projectTotals, emptyUsage, formatTokens } = await import("./chat-stats.ts");
    const { useChatStats, lastRunDuration } = await import("./stores/chat-stats.ts");
    const turn = {status:"done",usage:{...emptyUsage(),total:12},durationMs:1,toolCalls:{},sources:[],permissionRequests:0};
    const chat = {agent:"agent",session:"one",turns:[turn],cost:null};
    assert.equal(totalsOf([]).usage.total,null);
    assert.notEqual(formatTokens(null),formatTokens(0));
    assert.equal(projectTotals([chat,chat]).usage.total,24);
    const state = useChatStats.getState();
    state.hydrate("A");
    useChatStats.setState({chats:{"agent/one":chat,"agent/two":{...chat,session:"two"}}});
    state.resetChat("agent","one");
    assert.deepEqual(Object.keys(useChatStats.getState().chats),["agent/two"]);
    state.hydrate("B");
    assert.deepEqual(useChatStats.getState().chats,{});
    assert.equal(lastRunDuration("A", "agent/one"), undefined);
    assert.equal(lastRunDuration("A", "agent/two"), 1);
    assert.equal(lastRunDuration("B", "agent/two"), undefined);
  } finally { hooks.deregister(); }
});
