// Run the library tests with the Windows common controls dependency limited
// to the test binary. The desktop application has its own Tauri manifest.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const cwd = fileURLToPath(new URL("../desktop/src-tauri/", import.meta.url));
function run(program, args, capture = false) {
  const result = spawnSync(program, args, {
    cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", capture ? "pipe" : "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout;
}

const args = ["rustc", "--offline", "--locked", "--manifest-path", join(cwd, "Cargo.toml"),
  "--lib", "--profile", "test", "--message-format=json-render-diagnostics"];
if (process.platform === "win32") {
  args.push("--", "-C", "link-arg=/MANIFEST:EMBED", "-C",
    "link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
}
const artifact = run("cargo", args, true).trim().split(/\r?\n/).map(line => JSON.parse(line))
  .find(event => event.target?.name === "ce_ade_lib" && event.profile?.test && event.executable);
if (!artifact) throw new Error("Missing agent test executable");
run(artifact.executable, [
  "agent_cache::", "agent_cli::codex_catalog::", "agents::drivers::codex::", "agents::history::", "chat_cache_and_idle_settings_preserve_existing_values",
  "codex_app_server_models_",
  ...["missing_session_retry_", "attempt_tracker_", "history_", "saved_messages_reopen", "local_session_headers", "relinking_keeps",
    "session_records_are_read_leniently", "fast_mode_requires", "reasoning_is_set",
    "advertised_models_", "other_agents_keep", "the_prompt_command_reads", "a_down_loopback_mcp",
    "optional_dev_task", "an_older_prompt_request", "skill_groups_with_blank_lines",
    "plan_instructions_do_not_appear"].map(name => "agents::tests::" + name),
]);
