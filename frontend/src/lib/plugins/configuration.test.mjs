import test from "node:test";
import assert from "node:assert/strict";
import { pluginCommands, pluginEnabled, pluginCompatibility } from "./configuration.ts";

test("a selected agent alone does not establish runtime compatibility",()=>{
  assert.equal(pluginCompatibility("hermes",true,["codex"],[],true),"Agent not detected");
  assert.match(pluginCompatibility("hermes",true,[],["hermes"],true),/custom agent.*unverified/);
  assert.match(pluginCompatibility("hermes",true,["hermes"],[],false),/no installed skills/);
  assert.match(pluginCompatibility("hermes",false,["hermes"],[],true),/unavailable/);
});

test("explicit false overrides are preserved at each scope",()=>{
  const config={enabled:true,overrides:{"agent:a":false,"project:p":true,"both:a:p":false}};
  assert.equal(pluginEnabled(config,"p","a"),false);
  assert.equal(pluginEnabled(config,"q","a"),false);
  assert.equal(pluginEnabled(config,"q","b"),true);
  delete config.overrides["both:a:p"];
  assert.equal(pluginEnabled(config,"p","a"),true);
});

test("qualified commands separate owners and respect project scope",()=>{
  const entry=id=>({current:{info:{id},selected:["skills/debug"]},config:{enabled:true,overrides:{"project:off":false}}});
  const items=[entry("one/work"),entry("two/work")];
  assert.deepEqual(pluginCommands(items,"off","codex"),[]);
  assert.deepEqual(pluginCommands(items,"p","codex").map(c=>c.id),["one/work:debug","two/work:debug"]);
});
