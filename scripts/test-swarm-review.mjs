// Windows-only Tauri interaction test. No provider sessions or dev server.
import { writeFileSync, unlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { cwd, windowsHarness } from "./native-test-harness.mjs";
import { reviewBundle } from "../desktop/frontend/tests/swarm-review.mjs";

if (process.platform !== "win32") throw Error("The native review test requires Windows.");
const bundle = await reviewBundle();
const test = windowsHarness();
const path = join(cwd, "target", "swarm-review-" + process.pid + ".js");
writeFileSync(path, bundle, { flag:"wx" });
try {
  const result = spawnSync(test, ["--ignored", "--exact", "agents::swarm::review_ui::desktop_review", "--nocapture"], {
    cwd, stdio:"inherit", env:{ ...process.env, CE_ADE_TEST_REVIEW:path },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  unlinkSync(path);
}
