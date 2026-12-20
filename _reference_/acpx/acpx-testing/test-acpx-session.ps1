[CmdletBinding()]
param(
    [string]$Agent = 'codex',
    [int]$Timeout = 45,
    [string]$Cwd = (Get-Location).Path
)

$sessionName = "smoke-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
$token = "BLUE-FALCON-$(Get-Random -Minimum 100 -Maximum 999)"

Write-Host "Creating session '$sessionName' for [$Agent]..." -ForegroundColor Cyan
& acpx --cwd $Cwd $Agent sessions new --name $sessionName
if ($LASTEXITCODE -ne 0) {
    Write-Error "Failed to create session (exit $LASTEXITCODE)"
    exit $LASTEXITCODE
}

try {
    Write-Host "Turn 1: Storing token '$token'..." -ForegroundColor Cyan
    $r1 = (& acpx --cwd $Cwd --deny-all --timeout $Timeout --format quiet $Agent prompt -s $sessionName "Remember this exact token: $token. Reply only with STORED." 2>&1 | Out-String).Trim()
    Write-Host "  Reply 1 (exit $LASTEXITCODE): $r1"

    Write-Host "Turn 2: Checking recall..." -ForegroundColor Cyan
    $r2 = (& acpx --cwd $Cwd --deny-all --timeout $Timeout --format quiet $Agent prompt -s $sessionName "What was the exact token I asked you to remember? Reply with only the token." 2>&1 | Out-String).Trim()
    Write-Host "  Reply 2 (exit $LASTEXITCODE): $r2"

    $recalled = $r2 -like "*$token*"
    Write-Host ("Recall check: " + $(if ($recalled) { 'PASS' } else { 'FAIL' })) -ForegroundColor $(if ($recalled) { 'Green' } else { 'Red' })

    Write-Host "Session status:" -ForegroundColor Cyan
    & acpx --cwd $Cwd $Agent status -s $sessionName
}
finally {
    Write-Host "Closing session '$sessionName'..." -ForegroundColor DarkGray
    & acpx --cwd $Cwd $Agent sessions close $sessionName | Out-Null
}