# Embed the Common Controls v6 dependency for TaskDialogIndirect in the
# Windows unit harness only. Keep the installed desktop manifest unchanged.
$ErrorActionPreference = "Stop"
$crate = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "../desktop/src-tauri")).Path
$manifest = Join-Path $crate "Cargo.toml"
$dependency = "link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
Push-Location -LiteralPath $crate
try {
    $records = cargo rustc --offline --locked --manifest-path $manifest --lib --profile test --message-format=json-render-diagnostics -- -C link-arg=/MANIFEST:EMBED -C $dependency
    if ($LASTEXITCODE -ne 0) { throw "Agent test compilation failed" }
    $binary = $records | ConvertFrom-Json | Where-Object { $_.target.name -eq "ce_ade_lib" -and $_.profile.test -and $_.executable } | Select-Object -Last 1
    if (!$binary) { throw "Missing agent test executable" }
    $filters = @(
        "agent_cache::", "agent_cli::codex_catalog::", "agents::drivers::codex::", "agents::history::",
        "chat_cache_and_idle_settings_preserve_existing_values", "codex_app_server_models_",
        "agents::tests::history_", "agents::tests::saved_messages_reopen", "agents::tests::local_session_headers",
        "agents::tests::relinking_keeps", "agents::tests::session_records_are_read_leniently",
        "agents::tests::fast_mode_requires", "agents::tests::reasoning_is_set", "agents::tests::advertised_models_",
        "agents::tests::other_agents_keep", "agents::tests::the_prompt_command_reads",
        "agents::tests::a_down_loopback_mcp", "agents::tests::optional_dev_task", "agents::tests::an_older_prompt_request",
        "agents::tests::skill_groups_with_blank_lines", "agents::tests::plan_instructions_do_not_appear"
    )
    & $binary.executable @filters
    if ($LASTEXITCODE -ne 0) { throw "Agent history tests failed" }
} finally {
    Pop-Location
}
