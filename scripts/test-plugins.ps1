# Windows unit test binaries need Common Controls v6 for TaskDialogIndirect.
# Cargo's normal test linker does not inherit the desktop app's manifest.
param([switch]$Live, [switch]$Proxy)
$ErrorActionPreference = "Stop"
Push-Location -LiteralPath (Join-Path $PSScriptRoot "..")
try {
    $dependency = "link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
    $records = cargo rustc --offline --manifest-path src-tauri/Cargo.toml --profile test --lib --message-format=json-render-diagnostics -- -C link-arg=/MANIFEST:EMBED -C $dependency
    if ($LASTEXITCODE -ne 0) { throw "Plugin test build failed" }
    $artifact = $records | ConvertFrom-Json | Where-Object { $_.target.name -eq "ce_ade_lib" -and $_.profile.test -and $_.executable } | Select-Object -Last 1
    if (!$artifact) { throw "Missing ce-ade test executable" }
    $options = @("plugins::")
    if ($Live) { $options += @("--include-ignored", "--nocapture", "--skip", "live_headroom_proxy", "--skip", "competing_proxy_instance") }
    # Use a disposable home for the test process. Never inspect real agent settings.
    $fixture = Join-Path $PWD "src-tauri/target/plugin-checks/home-$([guid]::NewGuid())"
    $names = @(".claude/settings.json", ".codex/config.toml", ".hermes/config.yaml", ".acpx/config.json")
    foreach ($name in $names) {
        $file = Join-Path $fixture $name
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
        [IO.File]::WriteAllText($file, "# unchanged $name")
    }
    $oldHome = $env:HOME
    $oldProfile = $env:USERPROFILE
    try {
        $env:HOME = $fixture
        $env:USERPROFILE = $fixture
        & $artifact.executable @options
    } finally {
        $env:HOME = $oldHome
        $env:USERPROFILE = $oldProfile
    }
    if ($LASTEXITCODE -ne 0) { throw "Plugin tests failed" }
    foreach ($name in $names) {
        $file = Join-Path $fixture $name
        if ([IO.File]::ReadAllText($file) -cne "# unchanged $name") { throw "Agent configuration changed: $name" }
        [IO.File]::Delete($file)
        [IO.Directory]::Delete([IO.Path]::GetDirectoryName($file))
    }
    [IO.Directory]::Delete($fixture)
    Write-Host "Standalone agent configuration fixtures unchanged"
    if ($Proxy) {
        & $artifact.executable "plugins::compression::live_headroom_proxy" --ignored --nocapture
        if ($LASTEXITCODE -ne 0) { throw "Proxy integration failed" }
    }
} finally {
    Pop-Location
}
