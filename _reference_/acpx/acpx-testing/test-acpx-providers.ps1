[CmdletBinding()]
param(
    [string[]]$Agents = @('codex', 'claude', 'pi', 'openclaw'),
    [string]$Prompt = 'Reply with exactly: OK',
    [int]$Timeout = 30,
    [string]$Cwd = (Get-Location).Path,
    [switch]$VerboseAcpx
)

$exitCodeMap = @{
    0   = 'Success'
    1   = 'Agent/Runtime Error'
    2   = 'CLI Usage Error'
    3   = 'Timeout'
    4   = 'No Session Found'
    5   = 'Permission Denied'
    130 = 'Interrupted'
}

$results = foreach ($agent in $Agents) {
    $acpxArgs = @(
        '--cwd', $Cwd,
        '--deny-all',
        '--no-fs',
        '--no-terminal',
        '--timeout', $Timeout,
        '--format', 'quiet'
    )
    if ($VerboseAcpx) { $acpxArgs += '--verbose' }
    $acpxArgs += @($agent, 'exec', $Prompt)

    Write-Host "Testing [$agent]..." -ForegroundColor Cyan
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $rawOutput = (& acpx @acpxArgs 2>&1 | Out-String).Trim()
    $code = $LASTEXITCODE
    $sw.Stop()

    $status = if ($exitCodeMap.ContainsKey($code)) { $exitCodeMap[$code] } else { "Exit $code" }
    $preview = ($rawOutput -replace '\s+', ' ')
    if ($preview.Length -gt 80) { $preview = $preview.Substring(0, 77) + '...' }

    [PSCustomObject]@{
        Agent     = $agent
        OK        = ($code -eq 0)
        ExitCode  = $code
        Status    = $status
        Seconds   = [math]::Round($sw.Elapsed.TotalSeconds, 2)
        Response  = $preview
    }
}

$results | Format-Table -AutoSize