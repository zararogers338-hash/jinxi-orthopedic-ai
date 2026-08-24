param(
  [ValidateRange(1, 65535)]
  [int]$Port = 3000,

  [ValidateNotNullOrEmpty()]
  [string]$HostName = "127.0.0.1",

  [switch]$NoBrowser,
  [switch]$SkipInstall,

  [switch]$ReinstallBun
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $Root

$BunVersion = "1.3.14"
$Stage = "initialize launcher"
$ScriptExitCode = 0
$TranscriptStarted = $false
$Bun = $null

$LogsDirectory = Join-Path $Root "logs"
New-Item -ItemType Directory -Force -Path $LogsDirectory | Out-Null
$LogPath = Join-Path $LogsDirectory ("launcher-{0}.log" -f (Get-Date -Format "yyyyMMdd-HHmmss"))

try {
  Start-Transcript -LiteralPath $LogPath -Force | Out-Null
  $TranscriptStarted = $true
} catch {
  Write-Warning "[jinxi] Could not create a transcript log: $($_.Exception.Message)"
}

function Write-Stage {
  param([Parameter(Mandatory = $true)][string]$Name)
  $script:Stage = $Name
  Write-Host "[jinxi] stage : $Name" -ForegroundColor Cyan
}

function Get-LocalBunSpecification {
  $Architecture = $env:PROCESSOR_ARCHITEW6432
  if (-not $Architecture) { $Architecture = $env:PROCESSOR_ARCHITECTURE }

  switch ($Architecture.ToUpperInvariant()) {
    "AMD64" {
      return @{
        Asset = "bun-windows-x64-baseline.zip"
        Sha256 = "538f9c846355d9e847b2671bc00c47da4229a0befb24df3282b739770f3b475f"
      }
    }
    "ARM64" {
      return @{
        Asset = "bun-windows-aarch64.zip"
        Sha256 = "89841f5a57f2348b67ec0839b718f4bf4ea7d07c371c9ba4b77b6c790f918953"
      }
    }
    default {
      throw "Unsupported Windows CPU architecture '$Architecture'. Supported architectures: AMD64 and ARM64."
    }
  }
}

function Test-BunExecutable {
  param([Parameter(Mandatory = $true)][string]$Path)

  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
  try {
    $VersionOutput = & $Path --version 2>&1
    if ($LASTEXITCODE -ne 0) { return $false }
    return (($VersionOutput | Out-String).Trim() -eq $BunVersion)
  } catch {
    return $false
  }
}

function Get-Sha256 {
  param([Parameter(Mandatory = $true)][string]$Path)

  $Stream = [System.IO.File]::OpenRead($Path)
  $Sha256 = [System.Security.Cryptography.SHA256]::Create()
  try {
    $HashBytes = $Sha256.ComputeHash($Stream)
    return (($HashBytes | ForEach-Object { $_.ToString("x2") }) -join "")
  } finally {
    $Sha256.Dispose()
    $Stream.Dispose()
  }
}

function Install-LocalBun {
  $RuntimeRoot = Join-Path $Root ".runtime"
  $RuntimeDirectory = Join-Path $RuntimeRoot "bun-v$BunVersion"
  $BunPath = Join-Path $RuntimeDirectory "bun.exe"

  New-Item -ItemType Directory -Force -Path $RuntimeRoot | Out-Null

  if ($ReinstallBun -and (Test-Path -LiteralPath $RuntimeDirectory)) {
    Write-Host "[jinxi] removing the cached Bun runtime requested by -ReinstallBun"
    Remove-Item -LiteralPath $RuntimeDirectory -Recurse -Force
  }

  if (Test-BunExecutable -Path $BunPath) {
    Write-Host "[jinxi] bun   : $BunPath (v$BunVersion, cached)"
    return $BunPath
  }

  $LockPath = Join-Path $RuntimeRoot "bootstrap.lock"
  $LockStream = $null
  for ($Attempt = 1; $Attempt -le 60 -and -not $LockStream; $Attempt++) {
    try {
      $LockStream = [System.IO.File]::Open(
        $LockPath,
        [System.IO.FileMode]::OpenOrCreate,
        [System.IO.FileAccess]::ReadWrite,
        [System.IO.FileShare]::None
      )
    } catch {
      if ($Attempt -eq 60) {
        throw "Another launcher is still preparing Bun. Wait a minute, then try again. Lock: $LockPath"
      }
      Start-Sleep -Seconds 1
    }
  }

  $TemporaryDirectory = Join-Path $RuntimeRoot ("bootstrap-" + [Guid]::NewGuid().ToString("N"))
  try {
    if (Test-BunExecutable -Path $BunPath) { return $BunPath }

    $Specification = Get-LocalBunSpecification
    $Asset = $Specification.Asset
    $ExpectedHash = $Specification.Sha256
    $DownloadUrl = "https://github.com/oven-sh/bun/releases/download/bun-v$BunVersion/$Asset"
    if ($env:JINXI_BUN_DOWNLOAD_URL) { $DownloadUrl = $env:JINXI_BUN_DOWNLOAD_URL }

    New-Item -ItemType Directory -Force -Path $TemporaryDirectory | Out-Null
    $ArchivePath = Join-Path $TemporaryDirectory $Asset
    $ExtractPath = Join-Path $TemporaryDirectory "extracted"

    Write-Stage "download Bun runtime"
    Write-Host "[jinxi] bun   : not found; downloading project-local Bun v$BunVersion"
    Write-Host "[jinxi] url   : $DownloadUrl"

    [Net.ServicePointManager]::SecurityProtocol =
      [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $Downloaded = $false
    for ($DownloadAttempt = 1; $DownloadAttempt -le 3 -and -not $Downloaded; $DownloadAttempt++) {
      try {
        if (Test-Path -LiteralPath $ArchivePath) { Remove-Item -LiteralPath $ArchivePath -Force }
        Write-Host "[jinxi] download attempt $DownloadAttempt of 3..."
        Invoke-WebRequest -UseBasicParsing -Uri $DownloadUrl -OutFile $ArchivePath -TimeoutSec 180
        $Downloaded = $true
      } catch {
        if ($DownloadAttempt -eq 3) {
          throw "Bun download failed after 3 attempts. URL: $DownloadUrl. Check internet/proxy/firewall access to github.com. Last error: $($_.Exception.Message)"
        }
        Write-Warning "[jinxi] download attempt $DownloadAttempt failed: $($_.Exception.Message)"
        Start-Sleep -Seconds (2 * $DownloadAttempt)
      }
    }

    Write-Stage "verify Bun archive"
    $ActualHash = Get-Sha256 -Path $ArchivePath
    if ($ActualHash -ne $ExpectedHash) {
      throw "Bun archive checksum mismatch. Expected $ExpectedHash but received $ActualHash. Delete '$RuntimeRoot' and retry on a trusted network."
    }
    Write-Host "[jinxi] sha256: verified"

    Write-Stage "extract Bun runtime"
    New-Item -ItemType Directory -Force -Path $ExtractPath | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($ArchivePath, $ExtractPath)
    $ExtractedBun = Get-ChildItem -LiteralPath $ExtractPath -Filter "bun.exe" -File -Recurse |
      Select-Object -First 1
    if (-not $ExtractedBun) {
      throw "The verified Bun archive did not contain bun.exe. Archive: $ArchivePath"
    }

    if (Test-Path -LiteralPath $RuntimeDirectory) {
      Remove-Item -LiteralPath $RuntimeDirectory -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $RuntimeDirectory | Out-Null
    Copy-Item -LiteralPath $ExtractedBun.FullName -Destination $BunPath -Force
    Unblock-File -LiteralPath $BunPath -ErrorAction SilentlyContinue

    if (-not (Test-BunExecutable -Path $BunPath)) {
      throw "Downloaded Bun could not run or did not report the required version $BunVersion. Path: $BunPath"
    }
    Write-Host "[jinxi] bun   : $BunPath (v$BunVersion, installed)"
    return $BunPath
  } finally {
    if (Test-Path -LiteralPath $TemporaryDirectory) {
      Remove-Item -LiteralPath $TemporaryDirectory -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($LockStream) { $LockStream.Dispose() }
  }
}

function Show-FailureDetails {
  param([Parameter(Mandatory = $true)][System.Management.Automation.ErrorRecord]$Record)

  Write-Host ""
  Write-Host "============================================================" -ForegroundColor Red
  Write-Host "[jinxi] STARTUP FAILED" -ForegroundColor Red
  Write-Host "[jinxi] stage : $Stage"

  $CurrentException = $Record.Exception
  $Depth = 0
  while ($CurrentException -and $Depth -lt 5) {
    $Label = if ($Depth -eq 0) { "reason" } else { "caused" }
    Write-Host ("[jinxi] {0,-6}: {1}" -f $Label, $CurrentException.Message)
    $CurrentException = $CurrentException.InnerException
    $Depth++
  }

  switch -Wildcard ($Stage) {
    "prepare Bun*" {
      Write-Host "[jinxi] fix   : close other JINXI launchers and retry; use -ReinstallBun for a damaged cache."
    }
    "download Bun*" {
      Write-Host "[jinxi] fix   : check internet/proxy/firewall access to github.com, then run start-jinxi.cmd again."
    }
    "verify Bun*" {
      Write-Host "[jinxi] fix   : retry on a trusted network; never run an archive that fails its SHA-256 check."
    }
    "extract Bun*" {
      Write-Host "[jinxi] fix   : check free disk space and antivirus quarantine, then use -ReinstallBun."
    }
    "install dependencies*" {
      Write-Host "[jinxi] fix   : check npm registry access and available disk space, then retry."
    }
    "start server*" {
      Write-Host "[jinxi] fix   : inspect the server error immediately above and the log file below."
    }
    default {
      Write-Host "[jinxi] fix   : inspect the reason above and the detailed log below."
    }
  }
  Write-Host "[jinxi] log   : $LogPath"
  Write-Host "============================================================" -ForegroundColor Red
}

try {
  Write-Host ""
  Write-Host "JINXI / 2.0 stable launcher"
  Write-Host "root        $Root"
  Write-Host "log         $LogPath"
  Write-Host ""

  Write-Stage "validate project files"
  foreach ($RequiredFile in @("package.json", "bun.lock", "src\server.ts")) {
    $RequiredPath = Join-Path $Root $RequiredFile
    if (-not (Test-Path -LiteralPath $RequiredPath -PathType Leaf)) {
      throw "Required project file is missing: $RequiredPath. Extract the complete ZIP and retry."
    }
  }

  Write-Stage "prepare Bun runtime"
  $Bun = Install-LocalBun

  if (-not $SkipInstall) {
    Write-Stage "install dependencies"
    & $Bun install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) {
      throw "bun install --frozen-lockfile failed with exit code $LASTEXITCODE."
    }
  } else {
    Write-Host "[jinxi] dependencies: skipped by -SkipInstall"
  }

  Write-Stage "check existing service"
  $RequestedUrl = "http://${HostName}:${Port}"
  $ExistingService = $false
  try {
    $Existing = Invoke-RestMethod -Uri "$RequestedUrl/api/health" -TimeoutSec 2
    $ExistingService = ($Existing.ok -and $Existing.service -eq "jinxi-orthopedic-ai")
  } catch {
    $ExistingService = $false
  }

  if ($ExistingService) {
    Write-Host "[jinxi] existing workbench $RequestedUrl"
    if (-not $NoBrowser) { Start-Process $RequestedUrl }
  } else {
    Write-Stage "select listening port"
    while (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) {
      Write-Host "[jinxi] port $Port is in use; trying $($Port + 1)"
      $Port += 1
      if ($Port -gt 65535) { throw "No available TCP port remains after the requested port." }
    }

    if (-not $env:KIMI_API_KEY) {
      Write-Host "[jinxi] model credentials can be configured from the in-app Settings panel."
    }

    New-Item -ItemType Directory -Force -Path (Join-Path $Root "data") | Out-Null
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
      $WindowsPowerShell = Join-Path $PSHOME "powershell.exe"
      Start-Process $WindowsPowerShell -WindowStyle Hidden -ArgumentList @("-NoProfile", "-Command", $Probe) | Out-Null
    }

    Write-Host ""
    Write-Host "JINXI / 2.0"
    Write-Host "workbench  $Url"
    Write-Host "database   $env:JINXI_DB_PATH"
    Write-Host "stop       CTRL+C"
    Write-Host ""

    Write-Stage "start server"
    & $Bun src/server.ts
    if ($LASTEXITCODE -ne 0) {
      throw "JINXI server exited with code $LASTEXITCODE."
    }
  }
} catch {
  $ScriptExitCode = 1
  Show-FailureDetails -Record $_
} finally {
  $env:PORT = $null
  $env:HOST = $null
  $env:JINXI_DB_PATH = $null
  if ($TranscriptStarted) {
    try { Stop-Transcript | Out-Null } catch {}
  }
}

exit $ScriptExitCode
