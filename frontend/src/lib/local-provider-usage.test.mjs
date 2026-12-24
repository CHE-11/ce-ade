import test from "node:test";
import assert from "node:assert/strict";
import { localTurns, currencies, reportedTokens } from "./local-provider-usage.ts";

test("local periods use calendar boundaries, distinct projects and retained completed turns", () => {
  const now = new Date(2026,2,10,12);
  const turns = [1,3,4,9,10].map(day => ({ turnId:String(day), startedAt:+new Date(2026,2,day), status:"completed" }));
  turns.push({...turns[4]}, {...turns[4], turnId:"pending",status:null});
  const chat = {agent:"codex",session:"same",turns};
  const entries = [["project-one",{chat}],["project-two",{chat}],["bad",null]];
  const collect = period => localTurns(entries,["codex"],period,v => v,now).get("codex");
  assert.equal(collect("Today").length,2);
  assert.equal(collect("Last 7 days").length,6);
  assert.equal(collect("This month").length,10);
  assert.equal(localTurns(entries,[],"Today",v=>v,now).size,0);
});

test("provider fallback counts reported totals once and keeps unknown different from zero", () => {
  assert.equal(reportedTokens([]), null);
  assert.equal(reportedTokens([{usage:{input:15}}]), null);
  assert.equal(reportedTokens([{usage:{total:0}}]), 0);
  assert.equal(reportedTokens([{usage:{total:9,input:3,output:4,thought:2}}, {usage:{input:4,output:3,cachedRead:3}}]), 16);
});

test("mixed currencies are detected and missing values are ignored", () => {
  assert.equal(currencies([{}, {cost:null}]).size,0);
  assert.equal(currencies([{cost:{currency:"USD"}},{cost:{currency:"EUR"}}]).size,2);
});
