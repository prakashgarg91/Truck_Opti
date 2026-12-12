# Truck Opti: record the local journey on video and turn it into Clipy bundles (Windows).
# Run from the repo root:  powershell -ExecutionPolicy Bypass -File scripts\harness\clipy-journey.ps1
# First run only, with -Setup: installs the Clipy CLI (npm, global), Playwright's Chromium for this repo,
# and embedded-postgres + pg in D:\tmp\pgrace (the harness database). Nothing is uploaded: Clipy runs in
# local mode with no account.
param([switch]$Setup)
$ErrorActionPreference = 'Stop'
$repo = Resolve-Path (Join-Path $PSScriptRoot '..\..')
Set-Location $repo
if (-not $env:RACE_MODULES) { $env:RACE_MODULES = 'D:/tmp/pgrace' }

if ($Setup) {
  npm i -g @clipy/cli@0.22.1
  if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { winget install --id Gyan.FFmpeg -e --accept-package-agreements }
  if (-not (Test-Path 'node_modules')) { npm ci --no-audit --no-fund }
  if (-not (Test-Path 'frontend\node_modules')) { Push-Location frontend; npm ci --no-audit --no-fund; Pop-Location }
  npx playwright install chromium
  if (-not (Test-Path "$env:RACE_MODULES\node_modules\embedded-postgres")) {
    New-Item -ItemType Directory -Force $env:RACE_MODULES | Out-Null
    Push-Location $env:RACE_MODULES; npm init -y | Out-Null; npm i embedded-postgres pg; Pop-Location
  }
}

clipy --version
npm run test:journey:video
Write-Host ''
Write-Host 'Clipy bundles: evidence\journey\clipy\INDEX.md (one recording.arec + frames per browser)'
