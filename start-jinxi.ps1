param(
  [int]$Port = 3000,
  [string]$HostName = "127.0.0.1",
  [switch]$NoBrowser,
  [switch]$SkipInstall
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $Root

$Bun = (Get-Command bun -ErrorAction Stop).Source
if (-not $SkipInstall -and -not (Test-Path -LiteralPath (Join-Path $Root "node_modules\dcmjs"))) {
  Write-Host "[jinxi] installing dcmjs..."
  & $Bun install
  if ($LASTEXITCODE -ne 0) { throw "bun install failed with exit code $LASTEXITCODE" }
}

$RequestedUrl = "http://${HostName}:${Port}"
try {
  $Existing = Invoke-RestMethod -Uri "$RequestedUrl/api/health" -TimeoutSec 2
  if ($Existing.ok -and $Existing.service -eq "jinxi-orthopedic-ai") {
    Write-Host "[jinxi] existing workbench $RequestedUrl"
    if (-not $NoBrowser) { Start-Process $RequestedUrl }
    exit 0
  }
} catch {}

while (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) {
  Write-Host "[jinxi] port $Port is in use; trying $($Port + 1)"
  $Port += 1
  if ($Port -gt 65535) { throw "No available TCP port" }
}

if (-not $env:KIMI_API_KEY) {
  Write-Host "[jinxi] model credentials can be configured from the in-app Settings panel."
}

$env:PORT = [string]$Port
$env:HOST = $HostName
$env:JINXI_DB_PATH = Join-Path $Root "data\jinxi.sqlite"
$Url = "http://${HostName}:${Port}"

if (-not $NoBrowser) {
  $Probe = @"
`$deadline=(Get-Date).AddSeconds(30)
do {
  try {
    `$health=Invoke-RestMethod -Uri '$Url/api/health' -TimeoutSec 2
    if (`$health.ok) { Start-Process '$Url'; break }
  } catch {}
  Start-Sleep -Milliseconds 300
} while ((Get-Date) -lt `$deadline)
"@
  Start-Process powershell -WindowStyle Hidden -ArgumentList @("-NoProfile", "-Command", $Probe) | Out-Null
}

Write-Host ""
Write-Host "JINXI / 2.0"
Write-Host "workbench  $Url"
Write-Host "database   $env:JINXI_DB_PATH"
Write-Host "stop       CTRL+C"
Write-Host ""
try { & $Bun src/server.ts }
finally {
  $env:KIMI_API_KEY = $null
  $env:PORT = $null
  $env:HOST = $null
  $env:JINXI_DB_PATH = $null
}
