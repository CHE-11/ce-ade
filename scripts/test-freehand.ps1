param([switch]$Ubuntu)
$ErrorActionPreference = 'Stop'
# Tauri embeds the Common Controls v6 manifest in the app. The lib test
# executable needs it too for Windows to resolve the same imports.
$manifest = "link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
$messages = cargo rustc --offline --manifest-path src-tauri/Cargo.toml --lib --profile test --message-format=json-render-diagnostics -- -C link-arg=/MANIFEST:EMBED -C $manifest
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$binary = $messages | ConvertFrom-Json | Where-Object { $_.executable -and $_.profile.test } | Select-Object -Last 1 -ExpandProperty executable
if (!$binary) { throw 'Cargo did not report a test executable.' }
$filters = @('agents::freehand', 'missing_enabled_agents_keeps_every_agent_and_a_saved_list_round_trips', 'missing_agent_order_stays_empty_and_a_saved_order_round_trips', 'same_name_chats_stay_with_their_agent', 'the_prompt_command_reads_stdin_and_pins_the_record')
# Isolate connection changes from the running app. Ubuntu still uses its ACPX config.
$env:CE_ADE_FREEHAND_TEST_DIR = Join-Path (Get-Location) "src-tauri/target/freehand-tests-$PID"
if ($Ubuntu) { $filters += '--include-ignored' }
& $binary @filters
exit $LASTEXITCODE
