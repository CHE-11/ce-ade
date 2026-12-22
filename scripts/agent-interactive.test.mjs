import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

// Run this file as a minimal acpx CLI in the child, including its lazy imports.
async function prompt(permissionMode) {
  const session = {
    sendSession: () => "detached",
    sendSessionDirect: ({ sessionId, permissionMode }) => [sessionId, permissionMode],
  };
  const [{ sendSession }] = await Promise.all([session]);
  return sendSession({ sessionId: "existing", permissionMode });
}

if (process.argv[2] === "--fixture") {
  console.log(JSON.stringify(await prompt(process.argv[3])));
} else {
  test("interactive prompts retain the record and use each turn's permission", () => {
    const launcher = readFileSync(new URL("../src-tauri/src/agents/interactive-acpx.cjs", import.meta.url), "utf8");
    for (const mode of ["full-access", "read-project-strict", "edit-project-ask", "policy"]) {
      const result = spawnSync(process.execPath, [
        "-e", launcher, "--", fileURLToPath(import.meta.url), "--fixture", mode,
      ], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), ["existing", mode]);
    }
  });
}
