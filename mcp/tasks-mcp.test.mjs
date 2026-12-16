import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

test("task MCP forwards bounded waits and exposes delayed failure output", async () => {
  const directory = dirname(fileURLToPath(import.meta.url));
  const temporary = mkdtempSync(join(directory, ".task-test-"));
  const bridgeFile = join(temporary, "bridge.json");
  const queries = [];
  const posts = [];
  let done = false;
  const server = createServer(async (request, response) => {
    if (request.method === "POST") {
      let body = "";
      for await (const chunk of request) body += chunk;
      posts.push(JSON.parse(body));
    }
    const url = new URL(request.url, "http://localhost");
    queries.push(url);
    assert.equal(request.headers["x-ce-ade-session"], "chat-a");
    if (url.pathname === "/tasks/close" && posts.at(-1).runId === 10) {
      response.writeHead(400);
      return response.end(JSON.stringify({ error: "Another agent is using this task." }));
    }
    const task = { name: "Check", runId: 7, state: done ? "failed" : "running", running: !done, exitCode: done ? 2 : null };
    response.setHeader("content-type", "application/json");
    const copy = { ...task, name: "Check #8", runId: 9, terminalId: 11, sourceTask: "Check" };
    const run = posts.at(-1)?.parallel ? copy : task;
    response.end(JSON.stringify(url.pathname === "/tasks/log" ? { lines: ["TS2322"] } : url.pathname === "/tasks/run" ? run : { tasks: [task, copy] }));
  });
  let child;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    writeFileSync(bridgeFile, JSON.stringify({ port: server.address().port, token: "test" }));
    child = spawn(process.execPath, [join(directory, "tasks-mcp.mjs")], {
      cwd: directory,
      env: { ...process.env, CE_ADE_TASK_SESSION: "chat-a", CE_ADE_TASKS_BRIDGE: bridgeFile, CE_ADE_PROJECT: dirname(directory) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const pending = new Map();
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      pending.get(message.id)?.(message);
    });
    let nextId = 0;
    const call = (name, args) => new Promise((resolve, reject) => {
      const id = ++nextId;
      const timeout = setTimeout(() => reject(new Error("MCP test timed out")), 5000);
      pending.set(id, (message) => {
        clearTimeout(timeout);
        pending.delete(id);
        if (message.result.tools) return resolve(message.result.tools);
        if (message.result.isError) return reject(new Error(message.result.content[0].text));
        resolve(JSON.parse(message.result.content[0].text));
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: name ? "tools/call" : "tools/list", params: { name, arguments: args } })}\n`);
    });
    assert.equal((await call("run_task", { name: "Check" })).state, "running");
    await call("run_task", { name: "Check", restartRunId: 7, reveal: true });
    assert.deepEqual(posts.at(-1), { project: dirname(directory), name: "Check", restartRunId: 7, reveal: true });
    const copy = await call("run_task", { name: "Check", parallel: true });
    assert.deepEqual(posts.at(-1), { project: dirname(directory), name: "Check", parallel: true, reveal: false });
    assert.equal(copy.sourceTask, "Check");
    assert.equal(copy.terminalId, 11);
    assert.deepEqual(await call("task_status", { name: copy.name, runId: copy.runId }), copy);
    await call("task_log", { name: copy.name });
    assert.equal(queries.at(-1).searchParams.get("name"), "Check #8");
    const tools = await call(null);
    for (const name of ["stop_task", "close_task"]) {
      assert.deepEqual(tools.find(tool => tool.name === name).inputSchema.required, ["name", "runId"]);
      for (const runId of [undefined, -1, 1.5, "9"]) {
        await assert.rejects(call(name, { name: copy.name, runId }), /runId/);
      }
      await call(name, { name: copy.name, runId: copy.runId });
      assert.equal(queries.at(-1).pathname, "/tasks/" + name.split("_")[0]);
      assert.equal(posts.at(-1).runId, copy.runId);
    }
    await assert.rejects(call("close_task", { name: copy.name, runId: 10 }), /Another agent/);
    assert.equal(posts.at(-1).name, "Check #8");
    await call("run_task", { name: "Preview", command: "echo preview" });
    assert.deepEqual(posts.at(-1), { project: dirname(directory), name: "Preview", command: "echo preview", reveal: false });
    done = true;
    const result = await call("task_status", { name: "Check", runId: 7, waitSeconds: 100 });
    assert.equal(result.exitCode, 2);
    assert.equal(queries.at(-1).searchParams.get("runId"), "7");
    assert.equal(queries.at(-1).searchParams.get("waitSeconds"), "30");
    assert.deepEqual((await call("task_log", { name: "Check" })).lines, ["TS2322"]);
  } finally {
    if (child) {
      const closed = once(child, "close");
      child.kill();
      await closed;
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    unlinkSync(bridgeFile);
    rmdirSync(temporary);
  }
});
