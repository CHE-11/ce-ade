// Deterministic acpx stand-in for the native routing fixture. Only the provider
// is simulated. The MCP server is the project's debug binary.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const args = process.argv.slice(2);
const option = key => args.includes(key) ? args[args.indexOf(key) + 1] : null;
const home = process.env.CE_ADE_ROUTING_FIXTURE;
assert.ok(home && home === process.env.USERPROFILE);
process.on("uncaughtExceptionMonitor", error => appendFileSync(join(home, "fixture-errors.log"), error.stack + "\n"));
const cwd = option("--cwd");
assert.ok(resolve(cwd).startsWith(resolve(home)));
const name = option("--name") ?? option("-s") ?? args.at(-1);
const dir = join(home, ".acpx", "sessions");
mkdirSync(dir, { recursive:true });
const path = join(dir, name + ".json");
const send = value => console.log(JSON.stringify(value));
const write = record => writeFileSync(path, JSON.stringify(record));
if (args.includes("new") || args.includes("ensure")) {
  const record = { acpx_record_id:name, name, cwd, agent_command:"claude", closed:false, messages:[],
    acpx: { available_models:name === "single" ? ["claude-sonnet-4"] : ["claude-sonnet-4","claude-haiku-4"], config_options:[
      { id:"model", currentValue:"claude-sonnet-4", options:[{value:"claude-sonnet-4"},{value:"claude-haiku-4"}] },
      { id:"reasoning_effort", currentValue:"medium", options:[{value:"low"},{value:"medium"}] },
    ] } };
  write(record);
  send({id:name, name, cwd});
} else if (args.includes("set")) {
  const record = JSON.parse(readFileSync(path));
  const i = args.indexOf("set");
  record.acpx.config_options.find(o => o.id === args[i+1]).currentValue = args[i+2];
  write(record);
  send({ok:true});
} else if (args.includes("prompt")) {
  let prompt = "";
  for await (const chunk of process.stdin) prompt += chunk;
  const model = option("--model");
  const record = JSON.parse(readFileSync(path));
  const [selected, level] = record.acpx.config_options;
  assert.equal(selected.currentValue, model);
  const light = model === "claude-haiku-4";
  assert.equal(level.currentValue, light ? "low" : "medium");
  appendFileSync(join(home, "calls.log"), [name,model,level.currentValue].join(" ") + "\n");
  let text = "Final answer";
  const repair = name.includes("turn-repair");
  const partial = name.includes("turn-partial");
  const edited = join(home, partial ? "partial.txt" : "repair.txt");
  if (prompt.includes("Plan only.")) text = JSON.stringify({work:"Read fixture",checks:"Verify fixture"});
  else if ((repair || partial) && prompt.includes("Your limited role")) {
    assert.ok(light);
    writeFileSync(edited, "first edit", {flag:"wx"});
    if (partial) {
      console.error("Provider rate limit 429");
      process.exit(1);
    }
    text = "Edited repair.txt";
  } else if (repair && prompt.includes("Verify the assignment")) {
    assert.equal(readFileSync(edited, "utf8"), "first edit");
    text = "FAILED fixture needs correction";
  } else if (repair && prompt.includes("Review the original request")) {
    assert.ok(!light && prompt.includes("FAILED fixture"));
    text = "FIX update repair.txt and check it";
  } else if (repair && prompt.includes("Correct only")) {
    assert.ok(light);
    writeFileSync(edited, "fixed");
    text = "Fixed repair.txt";
  } else if (repair && prompt.includes("Re-run affected")) {
    assert.ok(light);
    assert.equal(readFileSync(edited, "utf8"), "fixed");
    text = "PASSED fixture";
  } else if (name === "repair") {
    assert.ok(!light && prompt.includes("Recheck: PASSED fixture"));
  } else if (name === "partial") {
    assert.ok(!light && prompt.includes("Inspect current files"));
    assert.equal(readFileSync(join(home, "partial.txt"), "utf8"), "first edit");
  }
  else if (prompt.includes("Your limited role")) {
    const config = JSON.parse(readFileSync(option("--mcp-config")));
    const server = config.mcpServers.find(s => s.name === "ce-ade-questions");
    const env = Object.fromEntries(server.env.map(pair => [pair.name, pair.value]));
    const exe = fileURLToPath(new URL("../../src-tauri/target/debug/ce-ade.exe", import.meta.url));
    const child = spawn(exe, server.args, {env:{...process.env,...env},stdio:["pipe","pipe","inherit"]});
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
    async function call(id, method, params) {
      child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
      const response = JSON.parse((await lines.next()).value);
      assert.equal(response.id, id);
      return response.result;
    }
    try {
      await call(1,"initialize",{protocolVersion:"2024-11-05",capabilities:{}});
      const result = await call(2,"tools/call",{name:"ask_question",arguments:{
        title:name, questions:[{question:"Which chat?", options:["first","second"]}],
      }});
      if (name.includes("stopping")) {
        assert.equal(result.isError, true);
        text = "Cancelled";
      } else {
        assert.ok(!result.isError,JSON.stringify(result));
        const answer = JSON.parse(result.content[0].text);
        assert.equal(answer.answers[0].selected[0], name.includes("first") ? "first" : "second");
        text = "Correct response received";
      }
    } finally { child.stdin.end(); }
  } else if (light) text = "PASSED fixture";
  else if (prompt.includes("Review the original request")) text = "Review passed";
  send({method:"session/update",params:{update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text}}}});
  send({id:"1",result:{stopReason:"end_turn",usage:{inputTokens:10,outputTokens:5}}});
} else send({ok:true});
