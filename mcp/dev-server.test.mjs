import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("dev MCP initializes and lists feedback tools from a nested workspace", () => {
  const requests = [
    { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18",
      capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
    { id: 3, method: "ping" },
    { id: 4, method: "tools/call", params: { name: "workspace", arguments: { profile: "another" } } },
  ];
  const child = spawnSync(process.execPath, [fileURLToPath(new URL("./dev-server.mjs", import.meta.url))], {
    cwd: new URL("../src-tauri/", import.meta.url),
    input: requests.map(request => JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n").join(""),
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  const replies = child.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(replies.map(reply => reply.id), [1, 2, 3, 4]);
  assert.equal(replies[0].result.serverInfo.name, "ce-ade");
  const names = replies[1].result.tools.map(tool => tool.name);
  for (const name of ["app_status", "workspace", "ui_tree", "console", "screenshot"]) {
    assert.ok(names.includes(name), name);
    const schema = replies[1].result.tools.find(tool => tool.name === name).inputSchema;
    assert.deepEqual(schema.properties.profile.enum, ["dev", "controller", "agent"]);
    assert.equal(schema.properties.profile.default, "dev");
  }
  assert.deepEqual(replies[2].result, {});
  assert.equal(replies[3].result.isError, true);
  assert.match(replies[3].result.content[0].text, /Unknown debug profile/);
});
