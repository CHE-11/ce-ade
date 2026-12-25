import { registerHooks } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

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
