import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import ts from "typescript";
import { DAEMON_AGENTS, builtinAgentLabel } from "./agent-models.ts";
import { AGENT_PERMISSIONS } from "./agent-security.ts";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { WORK_MODES } = await import("./agent-work-modes.ts");
hooks.deregister();

async function loadMatrix() {
  const source = await readFile(new URL("./compat-matrix.ts", import.meta.url), "utf8");
  const js = ts.transpileModule(source, {
    fileName: "compat-matrix.ts",
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const imports = {
    "./agent-models": { DAEMON_AGENTS, builtinAgentLabel },
    "./agent-security": { AGENT_PERMISSIONS },
    "./agent-work-modes": { WORK_MODES },
  };
  new Function("require", "exports", js)((key) => imports[key], exports);
  return exports;
}

test("the compatibility matrix covers every provider, work mode and security level", async () => {
  const { compatCaseKey, compatMatrixCases } = await loadMatrix();
  const cases = compatMatrixCases();
  assert.equal(cases.length, DAEMON_AGENTS.length * WORK_MODES.length * AGENT_PERMISSIONS.length);
  const keys = new Set(cases.map((item) => compatCaseKey(item.provider, item.workMode, item.permissionMode)));
  assert.equal(keys.size, cases.length);
  for (const provider of DAEMON_AGENTS) {
    for (const mode of WORK_MODES) {
      for (const permission of AGENT_PERMISSIONS) {
        assert.ok(keys.has(compatCaseKey(provider, mode.id, permission.mode)));
      }
    }
  }
});

test("simple checks omit the work-mode directive and plan checks keep it", async () => {
  const { compatPrompt } = await loadMatrix();
  const simple = WORK_MODES.find((mode) => mode.id === "simple");
  const plan = WORK_MODES.find((mode) => mode.id === "plan");
  assert.ok(simple && plan);
  assert.doesNotMatch(compatPrompt(simple, "full-access"), /ce-ade-mode/);
  assert.match(compatPrompt(plan, "full-access"), /ce-ade-mode/);
  assert.match(compatPrompt(plan, "full-access"), /single word ok/);
});

test("the copied report names failures and Plan's effective Read Only override", async () => {
  const { formatCompatReport } = await loadMatrix();
  const report = formatCompatReport([
    {
      ok: false,
      skipped: false,
      provider: "claude",
      workMode: "plan",
      permissionMode: "full-access",
      effectivePermission: "read-project-strict",
      durationMs: 12,
      status: "error",
      reply: null,
      summary: "Claude Code ended with status error.",
      error: "handshake failed",
    },
  ], "1 compatibility checks failed.");
  assert.match(report, /\[FAIL\] Claude Code · Plan · Full Access/);
  assert.match(report, /Effective security: read-project-strict/);
  assert.match(report, /handshake failed/);
});
