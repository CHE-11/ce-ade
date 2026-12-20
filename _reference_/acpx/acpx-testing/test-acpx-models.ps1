[CmdletBinding()]
param(
    [string]$Prompt = 'Respond with one word: pong',
    [int]$Timeout = 45
)

# Edit this matrix to match the models/options your installed adapters support
$targets = @(
    @{ Agent = 'codex';  Model = 'gpt-5.4'; ConfigOptions = @('reasoning_effort=low') }
    @{ Agent = 'claude'; Model = $null;     ConfigOptions = @() }
    @{ Agent = 'pi';     Model = $null;     ConfigOptions = @() }
)

$results = foreach ($t in $targets) {
    $acpxArgs = @(
        '--deny-all',
        '--no-fs',
        '--no-terminal',
        '--timeout', $Timeout,
        '--format', 'quiet'
    )
    if ($t.Model) {
        $acpxArgs += @('--model', $t.Model)
    }

    $acpxArgs += @($t.Agent, 'exec')

    foreach ($opt in $t.ConfigOptions) {
        $acpxArgs += @('--config-option', $opt)
    }
    $acpxArgs += $Prompt

    $label = if ($t.Model) { "$($t.Agent) ($($t.Model))" } else { "$($t.Agent) (default)" }
    Write-Host "Running $label..." -ForegroundColor Cyan

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $output = (& acpx @acpxArgs 2>&1 | Out-String).Trim()
    $code = $LASTEXITCODE
    $sw.Stop()

    [PSCustomObject]@{
        Agent    = $t.Agent
        Model    = if ($t.Model) { $t.Model } else { '(default)' }
        ExitCode = $code
        Seconds  = [math]::Round($sw.Elapsed.TotalSeconds, 2)
        Output   = ($output -replace '\s+', ' ')
    }
}

$results | Format-Table -AutoSize