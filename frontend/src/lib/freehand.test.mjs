import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";

const script = readFileSync(new URL("../../../src-tauri/src/agents/freehand-config.cjs", import.meta.url), "utf8");
const argv = ["/home/a user/freehand", "--model", "test", "acp"];
function setup(input, loadSession = true) {
  let written;
  const modules = {
    "node:os": { homedir: () => "/fixture" },
    "node:fs": {
      mkdirSync() {}, existsSync: () => true, readFileSync: () => input,
      writeFileSync(_, data) { written = JSON.parse(data); }, renameSync() {},
    },
    "node:child_process": {
      spawnSync(program, args) {
        assert.deepEqual([program, ...args], argv);
        return { stdout: JSON.stringify({ id: 1, result: { agentCapabilities: { loadSession } } }) };
      },
    },
  };
  runInNewContext(script, { require: key => modules[key], process: { argv: ["node", JSON.stringify(argv)], pid: 1 } });
  return written;
}

test("FreeHand registration preserves other agents and options", () => {
  const original = { agents: { other: { argv: ["other"] } }, timeout: 7 };
  const saved = setup(JSON.stringify(original));
  assert.deepEqual(saved, { ...original, agents: { ...original.agents, freehand: { argv } } });
  assert.deepEqual(setup(JSON.stringify(saved)), saved);
});

test("FreeHand registration rejects malformed or conflicting config and missing session support", () => {
  for (const value of ["{", "null", '{"agents":[]}', '{"agents":{"freehand":{"command":"custom"}}}']) {
    assert.throws(() => setup(value), /config|freehand/);
  }
  assert.throws(() => setup("{}", false), /session loading/);
});
