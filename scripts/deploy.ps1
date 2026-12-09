param(
    [string]$DeckHost = "steamdeck.local",
    [string]$DeckUser = "deck",
    [switch]$SkipBuild,
    [switch]$ZipOnly
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

if (-not $SkipBuild) {
    Write-Host "Building AlvaDeck..." -ForegroundColor Cyan
    pnpm build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if ($ZipOnly) {
    python scripts/package_zip.py
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Write-Host "Uploading AlvaDeck.zip to ${DeckUser}@${DeckHost}:~/Downloads/ ..." -ForegroundColor Cyan
    scp out/AlvaDeck.zip "${DeckUser}@${DeckHost}:~/Downloads/AlvaDeck.zip"
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Write-Host "Done! Install ~/Downloads/AlvaDeck.zip from Decky -> Developer -> Install Plugin from ZIP." -ForegroundColor Green
    exit 0
}

Write-Host "Deploying AlvaDeck to ${DeckUser}@${DeckHost}:~/homebrew/plugins/AlvaDeck ..." -ForegroundColor Cyan
ssh "${DeckUser}@${DeckHost}" "mkdir -p ~/homebrew/plugins/AlvaDeck"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

scp -r plugin.json package.json main.py LICENSE README.md dist py_modules "${DeckUser}@${DeckHost}:~/homebrew/plugins/AlvaDeck/"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Restarting Decky plugin_loader.service..." -ForegroundColor Cyan
ssh -t "${DeckUser}@${DeckHost}" "sudo systemctl restart plugin_loader.service"
Write-Host "AlvaDeck deployed!" -ForegroundColor Green
