import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runTool } from "./dev-server.mjs";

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
  assert.ok(!names.includes("view"), "Navigation must stay outside the read-only MCP");
  assert.ok(replies[1].result.tools.find(tool => tool.name === "screenshot").inputSchema.properties.targetId);
  assert.deepEqual(replies[2].result, {});
  assert.equal(replies[3].result.isError, true);
  assert.match(replies[3].result.content[0].text, /Unknown debug profile/);
});

test("a targeted screenshot requires the exact item in view before and after capture", async () => {
  const id = "connect-tab-host-projects-add-browse";
  const target = { profile: "agent", targetId: id };
  const paths = [];
  let visible = [];
  const request = async (profile, path, method = "GET") => {
    assert.equal(profile, "agent");
    assert.equal(method, "GET");
    paths.push(path);
    if (path === "screenshot") return { ok: true, body: { data: "iVBORw0KGgo" } };
    assert.equal(path, "view?id=" + id);
    return { ok: true, body: visible.shift() };
  };
  const screenshot = args => runTool("screenshot", args, request);
  assert.equal((await screenshot({ profile: "agent" })).isError, true);
  assert.deepEqual(paths, []);
  const shown = { id, inView: true };
  const hidden = { id, inView: false };
  visible = [hidden, { ...shown, id: id + "-label" }, shown, hidden, shown, shown];
  assert.equal((await screenshot(target)).isError, true);
  assert.equal((await screenshot(target)).isError, true);
  assert.ok(!paths.includes("screenshot"));
  assert.equal((await screenshot(target)).isError, true, "Discard captures when the target disappears");
  assert.equal((await screenshot(target)).content[0].type, "image");
  assert.equal((await screenshot({ profile: "agent", wholeWindow: true })).content[0].type, "image");
  assert.equal(visible.length, 0);
});

test("scoped UI reads go directly to the selected window and preserve literal IDs", async () => {
  const id = "folder-A&B";
  const result = await runTool("ui_tree", { profile: "controller", idPrefix: id }, async (profile, path) => {
    assert.equal(profile, "controller");
    assert.equal(path, "view?idPrefix=folder-A%26B");
    return { ok: true, body: { nodes: [{ id, inView: true }] } };
  });
  assert.deepEqual(JSON.parse(result.content[0].text), { count: 1, nodes: [{ id, inView: true }] });
});
