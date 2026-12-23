# Testing Paseo file access on Windows

ACPX is the default. Select Paseo for new single-project Codex text chats. The desktop stores local project-specific metadata in `paseo-records` and the agent ID in a sibling `.paseo` file. The authenticated daemon owns the timeline under `paseo-chats`. Existing sidecars next to older ACPX records remain readable. To continue a legacy ACPX transcript, explicitly switch back to ACPX. Opening it requires only local history.

With Paseo selected, the daemon controls target the project worker. When multiple profiles are active, use the relevant project window. The temporary connection test is independent of chat. Model refresh uses the daemon provider API. Other providers, custom policies, media and multi-project turns require ACPX until equivalent permission enforcement is available.

If Windows reports that the elevated sandbox requires root read access, the current project-only profile is incompatible with that sandbox. Keep the project restriction in place. A successful model listing does not prove that a provider can open a thread.

In **Settings → AI Agent → Runtimes**, choose **Check** beside Paseo. If the versions match, **Test connection** checks discovery and shutdown. The separate tests below exercise a disposable Codex reviewer. They do not enable project sessions, comparisons or imports.

With ACPX selected, for a managed discovery check, choose **Start daemon**. Wait for **connected** and a model list. Leave Settings and return to verify reuse. Choose **Reconnect** and wait for the same catalog. Choose **Stop daemon** and confirm **stopped**. Each launch uses a fresh local profile under `paseo-managed`. The worker checks ownership before stopping the daemon. If it cannot confirm shutdown, check the managed profile privately before starting another daemon. Report only the state and failure stage. Keep logs and profile contents private.

## CLI 0.22.3 compatibility checkpoint

Keep the installed 0.22.3 CLI. The Node bridge imports the public SDK through `frontend/scripts/paseo-client.mjs` using the 0.22.3 pin in `frontend/package.json`. The 0.22.1 Windows fixture is historical evidence only.

1. The 76 JavaScript and declaration files in the 0.22.1 client distribution matched their 0.22.3 counterparts byte for byte. Verify the CLI and protocol separately before relying on live behavior.
2. Run the offline tests with `node --test scripts/paseo-bridge.test.mjs scripts/paseo-daemon.test.mjs scripts/paseo-file-tools.test.mjs scripts/paseo-session.test.mjs`. Check the matching version succeeds and mismatched versions, including 0.22.1, fail.
3. Verify the bundled diagnostic and notices, run the temporary connection check and repeat the controlled Windows checks below. Record sanitized results separately for the new pair. Verify project isolation independently before relying on a new provider version. Revert the candidate dependency, lockfile and checks together if the probe fails.

## Offline Windows file checks

From the repository root, with an existing Rust build directory and Node.js available, run these commands separately.

```powershell
rustc --edition 2024 --test scripts/paseo-native-tests.rs -o src-tauri/target/paseo-native-tests.exe
.\src-tauri\target\paseo-native-tests.exe
```

The standalone suite creates disposable directories in `src-tauri/target`. It uses real Windows handles and transactions with simulated application settings. It checks read-only included projects, revocation, denial, conflicting contents and identities, rename races, hard links and directory junctions. The separate symbolic link test requires a host that already supports link creation. Unsupported transactional filesystems reject writes. These fixtures alone cannot establish provider isolation.

The Windows host checks the portable settings file, local machine profile, settings folder pointer and pending save journal. It checks file identity, size and last write time. A detected change revokes the entire turn, even if the earlier policy returns. Publication takes the same storage lock as settings saves and holds existing policy files open against writes and replacement. The standalone checks use disposable files and a separate Node writer. They do not verify live Tauri settings or changes that preserve all observed metadata.

The Windows tests exercise two parts of a restricted session without starting a real daemon or model.

- `scripts/paseo-session.test.mjs` checks that a single SDK submission is tied to a host turn, daemon, agent and provider. Its loopback test drives the scripted Responses server through six file calls and a final reply with a simulated host. The failure cases cover a lost connection during approval, inconsistent turn IDs and disagreement between the streamed and final text.
- `agents::tests::paseo_host_requires_registered_turn_and_current_policy` uses fixture projects, the real turn registry and Windows file transactions. Rust starts a Node worker that uses the installed public SDK with a simulated daemon. A second Node process stands in for the restricted provider. The test denies one edit, approves a Unicode patch, reads back the file, checks the streamed text and verifies local settings invalidation. The library test binary needs the Common Controls v6 manifest linker arguments used by `scripts/native-test-harness.mjs`.

For the native fixture the daemon starts a stdio proxy. Its single-use Windows named pipe carries the app-server protocol to the SDK worker. The worker starts a fixed launcher module and accepts file calls and acknowledged text only over the private Node IPC channel inherited by that child. The native launcher rejects a missing channel. Copying the SDK message provides no access to that endpoint. The SDK correlation IDs do not select the proxy pipe or launcher.

The proxy still carries provider traffic. Its connection does not prove the identity of a real daemon. Keep this path limited to disposable scripted fixtures until the daemon side, live policy changes and Windows isolation are verified. The older named file channel is reserved for simulated streams in unit tests.

## Run the controlled checks

Use the repository root, the project's installed pnpm dependencies and Node.js 22 or newer. The verified combination used Node.js 24.11.0, `@getpaseo/client` and `@getpaseo/cli` 0.22.1 and `@openai/codex` 0.179.0. The daemon test needs the matching Paseo CLI on PATH. Supply the absolute path to the Codex package's JavaScript entry point. The Windows command shim is unsuitable for this argument.

Run each command separately. Stop at the first nonzero exit code.

```powershell
$entry = (Resolve-Path -LiteralPath '.\_reference_\paseo\paseo-testing\probe-codex-0.179.0\node_modules\@openai\codex\bin\codex.js').Path
node --test scripts/paseo-file-tools.test.mjs scripts/paseo-profile-guard.test.mjs
node scripts/paseo-policy-check.mjs $entry --no-tools
node scripts/paseo-policy-check.mjs $entry --file-tools
node scripts/paseo-smoke-test.mjs --chat --file-tools "--codex-entry=$entry"
```

The example path is an ignored local installation. Substitute the path to your test installation on another checkout. Keep both `--chat` and `--file-tools` on the last command. The ordinary chat probe uses a real model.

1. The first policy check starts an ephemeral thread without a prompt. Expect `thread` to be `no-tools`. A missing isolation acknowledgement, attached environment, inherited instructions, wrong profile or broader approval policy blocks the test.
2. The direct file check starts a scripted Responses provider on a random loopback port. It checks the tool catalog on every request. Expect eight requests, seven tool calls, one creation and a final stage of `verified`.
3. The smoke test starts an authenticated Paseo daemon, runs the same fixture through the public SDK and checks the timeline and final reply. Expect `completed` to be true, an empty failure list and the launcher events `isolated`, `submitted` and `verified` in order. Optional queries can receive a method-unavailable reply. The daemon must stop successfully.

The separately ignored Windows test `agents::tests::paseo_daemon_restricted_file_fixture` requires the exact local Codex entry shown above and permission to launch the provider. Rust supplies the private stdin and stdout streams for `--chat --native-files`. This mode is reserved for that harness. It checks the scripted Responses sequence against Windows file transactions, including denial of a sibling read and an edit, approval of a patch, readback and a final streamed `Finished`. A missing prerequisite must leave the test unverified. Never substitute the ordinary chat probe.

## What this proves

The simulated provider uses the project snapshot service with the logical root `main`. Listing and literal search return up to 100 supplied names. The snapshot fixture grants one creation for two minutes. Replacement and unique-match patch operations require separate host approvals. The Rust host rechecks project policy, file identity and content before committing. The offline host test uses scripted decisions and fixture settings.

For regression checks, a missing runtime on a prompt selects ACPX. Unknown prompt runtimes fail deserialization. The SDK bridge uses `refresh`, `timeline.subscribe` and `run` for probes. Interactive sessions use `send`, `timeline.refetch` and `respondToPermission` with verified session ownership. Never replay a prompt after uncertain delivery.

The host reads a generated text file into a snapshot. The reviewer can request that snapshot by its exact logical name. A sibling path and an unlisted name both fail. The host can create one fixed file with predetermined content, once. A sibling write, an unapproved name and replay of the creation all fail. The test checks the allowed contents, unchanged sibling marker and absence of the denied file. No model-supplied path reaches the filesystem.

This is a host grant for a fixture. It does not exercise the provider's interactive approval dialog, grant shell access, or validate arbitrary project files, symlinks, editing, session restoration or simultaneous model generation. Run those checks separately before trusting a provider update.

## Diagnose failures

The local Windows policy rejected MXC. The elevated backend reported `updateRequired` in a fresh Codex home. Either condition blocks the standard filesystem test. A successful reviewer check can coexist with that failure because the reviewer has no attached environment. Leave global permissions and managed settings unchanged.

For a launcher failure, check the reported stage and rerun the direct checks before investigating the SDK. The tests keep private disposable homes in `_reference_/paseo/paseo-testing/probe-*`. Share only the sanitized outcomes in `scripts/fixtures/paseo-windows-0.22.1.json`. Keep logs, paths, account data and generated markers private.

## Distribution and rollback

`pnpm build:paseo` generates the discovery diagnostic and `THIRD-PARTY-NOTICES.txt` in `src-tauri/paseo-resources`. The build collects license and notice files from the bundled dependencies, including the Apache-2.0 Paseo client, protocol and relay packages. The local Codex test installation and scripted provider are outside the resource directory.

To stop using the optional integration, stop running the checks. The test does not change the default runtime, installed CLI, saved chats, ACPX Test or the Paseo external editor preference.
