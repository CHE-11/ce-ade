[CmdletBinding()]
param(
    [string[]]$Agents = @('codex', 'claude'),
    [string]$Prompt = 'Give one sentence explaining what ACP is.',
    [int]$Timeout = 45,
    [string]$Cwd = (Get-Location).Path,
    [switch]$AsJsonObjects
)

$format = if ($AsJsonObjects) { 'json' } else { 'text' }

$acpxArgs = @(
    '--cwd', $Cwd,
    '--deny-all',
    '--no-fs',
    '--no-terminal',
    '--timeout', $Timeout,
    '--format', $format
)
if ($AsJsonObjects) { $acpxArgs += '--json-strict' }

$acpxArgs += @('compare') + $Agents + @('--', $Prompt)

if ($AsJsonObjects) {
    $json = (& acpx @acpxArgs | Out-String)
    if ($LASTEXITCODE -ne 0 -and -not $json.Trim()) {
        Write-Error "acpx compare failed with exit code $LASTEXITCODE"
        exit $LASTEXITCODE
    }
    $json | ConvertFrom-Json
}
else {
    & acpx @acpxArgs
}