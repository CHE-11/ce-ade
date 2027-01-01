// The Windows lib test harness imports TaskDialogIndirect through Tauri.
// Only the application executable normally receives a Common Controls v6 manifest.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
export const cwd = fileURLToPath(new URL("../desktop/src-tauri/", import.meta.url));

export function run(command, args, capture = false, env = process.env) {
  const result = spawnSync(command, args, {
    cwd, env, encoding: "utf8", stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout;
}

export function windowsHarness() {
  const output = run("cargo", [
    "rustc", "--locked", "--lib", "--profile", "test", "--message-format=json-render-diagnostics",
    "--", "-C", "link-arg=/MANIFEST:EMBED",
    "-C", "link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'",
  ], true);
  const harness = output.trim().split(/\r?\n/).map(line => JSON.parse(line))
    .find(entry => entry.reason === "compiler-artifact" && entry.target.name === "ce_ade_lib"
      && entry.profile.test && entry.executable);
  if (!harness) throw new Error("Cargo did not produce the ce-ade test harness.");
  return harness.executable;
}
