# Testing Paseo file access on Windows

ACPX remains the chat runtime. In **Settings → AI Agent → Providers and Models**, choose **Check installation** beside Paseo CLI. If the versions match, **Test connection** checks discovery and shutdown. The separate tests below exercise a disposable Codex reviewer. They do not enable project sessions, comparisons or imports.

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

## What this proves

The host reads a generated text file into a snapshot. The reviewer can request that snapshot by its exact logical name. A sibling path and an unlisted name both fail. The host can create one fixed file with predetermined content, once. A sibling write, an unapproved name and replay of the creation all fail. The test checks the allowed contents, unchanged sibling marker and absence of the denied file. No model-supplied path reaches the filesystem.

This is a host grant for a fixture. It does not exercise the provider's interactive approval dialog, grant shell access, or validate arbitrary project files, symlinks, editing, session restoration or simultaneous model generation. Keep the production runtime gate closed until those cases are addressed.

## Diagnose failures

The local Windows policy rejected MXC. The elevated backend reported `updateRequired` in a fresh Codex home. Either condition blocks the standard filesystem test. A successful reviewer check can coexist with that failure because the reviewer has no attached environment. Leave global permissions and managed settings unchanged.

For a launcher failure, check the reported stage and rerun the direct checks before investigating the SDK. The tests keep private disposable homes in `_reference_/paseo/paseo-testing/probe-*`. Share only the sanitized outcomes in `scripts/fixtures/paseo-windows-0.22.1.json`. Keep logs, paths, account data and generated markers private.

## Distribution and rollback

`pnpm build:paseo` generates the discovery diagnostic and `THIRD-PARTY-NOTICES.txt` in `src-tauri/paseo-resources`. The build collects license and notice files from the bundled dependencies, including the Apache-2.0 Paseo client, protocol and relay packages. The local Codex test installation and scripted provider are outside the resource directory.

To stop using the optional integration, stop running the checks. The test does not change the default runtime, installed CLI, saved chats, ACPX Test or the Paseo external editor preference.
