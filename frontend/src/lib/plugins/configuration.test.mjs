import test from "node:test";
import assert from "node:assert/strict";
import { matchPlugin, pluginCommands, pluginEnabled, pluginCompatibility } from "./configuration.ts";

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

test("local folder commands use the package and skill folders and start disabled", () => {
  const item = {
    current: { info: { id: "local/teaching", source: "local:" }, selected: ["skills/create-learning-path"] },
    config: { enabled: false, overrides: {} },
  };
  assert.deepEqual(pluginCommands([item], "work", "aichat"), []);
  item.config.overrides["project:work"] = true;
  assert.deepEqual(pluginCommands([item], "work", "aichat").map(c => c.id), ["local/teaching:create-learning-path"]);
  assert.deepEqual(pluginCommands([item], "other", "aichat"), []);
});

test("panel search matches a plugin by ID or by its skills",()=>{
  const item={current:{info:{id:"Obra/Superpowers"},selected:["skills/debug","skills/plan"]}};
  assert.deepEqual(matchPlugin(item,""),{skills:["skills/debug","skills/plan"],bySkill:false});
  assert.deepEqual(matchPlugin(item,"superpowers"),{skills:["skills/debug","skills/plan"],bySkill:false});
  assert.deepEqual(matchPlugin(item,"debug"),{skills:["skills/debug"],bySkill:true});
  assert.equal(matchPlugin(item,"missing"),null);
});
