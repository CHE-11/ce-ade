// Deterministic Claude stand-in for the native routing fixture. Only the provider
// is simulated. The MCP server is the project's debug binary.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const args = process.argv.slice(2);
const option = key => args.includes(key) ? args[args.indexOf(key) + 1] : null;
const home = process.env.USERPROFILE || process.env.HOME;
assert.ok(home);
process.on("uncaughtExceptionMonitor", error => appendFileSync(join(home, "fixture-errors.log"), error.stack + "\n"));
const cwd = process.cwd();
assert.ok(resolve(cwd).startsWith(resolve(home)));
const name = option("--session") ?? "";
const model = option("--model") ?? "claude-sonnet-4";
const effort = option("--effort") ?? "medium";
const send = value => console.log(JSON.stringify(value));
const models = [
  { value: "claude-sonnet-4", displayName: "Claude Sonnet 4", supportedEffortLevels: ["low", "medium"] },
  { value: "claude-haiku-4", displayName: "Claude Haiku 4", supportedEffortLevels: ["low", "medium"] },
];

function promptText(message) {
  const content = message?.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(block => block?.type === "text").map(block => block.text ?? "").join("\n");
}

async function askQuestion(title) {
  const configPath = option("--mcp-config");
  assert.ok(configPath, "The routing fixture needs the question server.");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const server = config.mcpServers["ce-ade-questions"] ?? Object.values(config.mcpServers ?? {}).find(item => item?.args);
  assert.ok(server, "Missing ce-ade-questions.");
  const env = { ...process.env, ...(server.env ?? {}) };
  // The daemon rewrites the question server to its own executable. In this test that is the copied harness.
  const exe = server.command || fileURLToPath(new URL("../../desktop/src-tauri/target/debug/ce-ade.exe", import.meta.url));
  const child = spawn(exe, server.args ?? [], { env, stdio: ["pipe", "pipe", "inherit"] });
  child.on("error", error => appendFileSync(join(home, "fixture-errors.log"), error.stack + "\n"));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function call(id, method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const next = await lines.next();
    if (next.done) throw Error(`Question server ${exe} closed before answering ${method}.`);
    const response = JSON.parse(next.value);
    assert.equal(response.id, id);
    return response.result;
  }
  try {
    await call(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {} });
    return await call(2, "tools/call", { name: "ask_question", arguments: {
      title, questions: [{ question: "Which chat?", options: ["first", "second"] }],
    }});
  } finally { child.stdin.end(); }
}

async function reply(prompt) {
  const light = model === "claude-haiku-4";
  assert.equal(effort, light ? "low" : "medium");
  appendFileSync(join(home, "calls.log"), [name, model, effort].join(" ") + "\n");
  let text = "Final answer";
  const repair = name.includes("turn-repair") || name.includes("repair");
  const partial = name.includes("turn-partial") || name.includes("partial");
  const edited = join(home, partial ? "partial.txt" : "repair.txt");
  if (prompt.includes("Plan only.")) text = JSON.stringify({ work: "Read fixture", checks: "Verify fixture" });
  else if ((repair || partial) && prompt.includes("Your limited role")) {
    assert.ok(light);
    writeFileSync(edited, "first edit", { flag: "wx" });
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
  } else if (name.includes("repair") && prompt.includes("Review and finalize")) {
    assert.ok(!light && prompt.includes("Recheck: PASSED fixture"));
  } else if (name.includes("partial") && prompt.includes("Review and finalize")) {
    assert.ok(!light && prompt.includes("Inspect current files"));
    assert.equal(readFileSync(join(home, "partial.txt"), "utf8"), "first edit");
  } else if (prompt.includes("Your limited role") || name.includes("stopping") || name.includes("cancelled")) {
    const result = await askQuestion(name);
    if (name.includes("stopping") || name.includes("cancelled")) {
      // A cancelled daemon question can come back as a tool error or as a skip.
      let skipped = false;
      try { skipped = JSON.parse(result.content?.[0]?.text ?? "").status === "skipped"; } catch {}
      assert.ok(result.isError === true || skipped, JSON.stringify(result));
      text = "Cancelled";
    } else {
      assert.ok(!result.isError, JSON.stringify(result));
      const answer = JSON.parse(result.content[0].text);
      const session = name.includes("first") ? "first" : name.includes("second") ? "second" : name;
      const row = answer.answers?.[0] ?? {};
      assert.equal(row.selected?.[0] ?? row.answer, session);
      text = "Correct response received";
    }
  } else if (light) text = "PASSED fixture";
  else if (prompt.includes("Review the original request")) text = "Review passed";
  send({ type: "assistant", message: { id: "msg-1", content: [{ type: "text", text }] } });
  send({ type: "result", subtype: "success", is_error: false, result: text, usage: { input_tokens: 10, output_tokens: 5 } });
}

const input = createInterface({ input: process.stdin });
for await (const line of input) {
  if (!line.trim()) continue;
  const message = JSON.parse(line);
  if (message.type === "control_request") {
    const subtype = message.request?.subtype;
    const response = subtype === "initialize" ? { models } : {};
    send({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
    if (subtype === "interrupt") {
      send({ type: "result", subtype: "error", is_error: true, result: "cancelled" });
    }
    continue;
  }
  if (message.type === "user") await reply(promptText(message));
}
