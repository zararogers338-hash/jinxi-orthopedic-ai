[CmdletBinding()]
param(
  [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA "Programs\Jinxi"),
  [string]$DataRoot = (Join-Path $env:LOCALAPPDATA "Jinxi\data"),
  [switch]$NoLaunch,
  [switch]$NoShortcuts,
  [switch]$NoRegistry,
  [switch]$Quiet
)

$ErrorActionPreference = "Stop"
$Version = "2.0.0"
$ProductName = "Jinxi Orthopedic AI"
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot)
$DataRoot = [IO.Path]::GetFullPath($DataRoot)
$PayloadZip = Get-ChildItem -LiteralPath $PSScriptRoot -Filter "Jinxi-v*-windows-x64-portable.zip" -File | Select-Object -First 1
if (-not $PayloadZip) { throw "Portable runtime payload was not found." }

function Write-InstallStatus([string]$Message) {
  if (-not $Quiet) { Write-Host "[Jinxi] $Message" }
}

function Test-ReleaseManifest([string]$Root) {
  $ManifestPath = Join-Path $Root "RELEASE-MANIFEST.sha256"
  if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) { throw "Release manifest is missing." }
  foreach ($Line in Get-Content -LiteralPath $ManifestPath) {
    if ($Line -notmatch '^([0-9A-Fa-f]{64})\s+\*(.+)$') { throw "Invalid release manifest line: $Line" }
    $Expected = $Matches[1].ToUpperInvariant()
    $Relative = $Matches[2].Replace('/', [IO.Path]::DirectorySeparatorChar)
    if ([IO.Path]::IsPathRooted($Relative) -or $Relative.Contains("..")) { throw "Unsafe manifest path: $Relative" }
    $FilePath = Join-Path $Root $Relative
    if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) { throw "Release file is missing: $Relative" }
    $Actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $FilePath).Hash
    if ($Actual -ne $Expected) { throw "Release hash mismatch: $Relative" }
  }
}

function Stop-InstalledServer([string]$ExpectedExe) {
  $ExpectedExe = [IO.Path]::GetFullPath($ExpectedExe)
  Get-Process -Name "Jinxi.Server" -ErrorAction SilentlyContinue | ForEach-Object {
    try {
      if ([string]::Equals([IO.Path]::GetFullPath($_.Path), $ExpectedExe, [StringComparison]::OrdinalIgnoreCase)) {
        $ProcessId = $_.Id
        Stop-Process -Id $ProcessId -Force -ErrorAction Stop
        Wait-Process -Id $ProcessId -Timeout 10 -ErrorAction SilentlyContinue
        if (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) { throw "Installed Jinxi process did not exit." }
      }
    } catch { throw "Failed to stop installed Jinxi: $($_.Exception.Message)" }
  }
}

$Stage = Join-Path ([IO.Path]::GetTempPath()) ("JinxiInstall-" + [guid]::NewGuid().ToString("N"))
try {
  Write-InstallStatus "Verifying and extracting runtime..."
  New-Item -ItemType Directory -Path $Stage -Force | Out-Null
  Expand-Archive -LiteralPath $PayloadZip.FullName -DestinationPath $Stage -Force
  $PayloadRoot = Get-ChildItem -LiteralPath $Stage -Directory | Where-Object {
    Test-Path -LiteralPath (Join-Path $_.FullName "Jinxi.Server.exe")
  } | Select-Object -First 1
  if (-not $PayloadRoot) { throw "Extracted runtime root is invalid." }
  Test-ReleaseManifest -Root $PayloadRoot.FullName

  Stop-InstalledServer -ExpectedExe (Join-Path $InstallRoot "Jinxi.Server.exe")
  New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
  New-Item -ItemType Directory -Path $DataRoot -Force | Out-Null
  $Copied = $false
  for ($Attempt = 0; $Attempt -lt 20; $Attempt++) {
    try {
      Copy-Item -Path (Join-Path $PayloadRoot.FullName "*") -Destination $InstallRoot -Recurse -Force -ErrorAction Stop
      $Copied = $true
      break
    } catch {
      if ($Attempt -eq 19) { throw }
      Start-Sleep -Milliseconds 250
    }
  }
  if (-not $Copied) { throw "Runtime files were not copied." }
  Test-ReleaseManifest -Root $InstallRoot

  if (-not $NoShortcuts) {
    Write-InstallStatus "Creating shortcuts..."
    $Shell = New-Object -ComObject WScript.Shell
    $WScriptPath = Join-Path $env:SystemRoot "System32\wscript.exe"
    $LauncherPath = Join-Path $InstallRoot "launch-jinxi.vbs"
    $IconPath = Join-Path $InstallRoot "Jinxi.Server.exe"
    $Desktop = [Environment]::GetFolderPath("Desktop")
    $StartMenu = Join-Path ([Environment]::GetFolderPath("Programs")) "Jinxi"
    New-Item -ItemType Directory -Path $StartMenu -Force | Out-Null
    foreach ($ShortcutPath in @((Join-Path $Desktop "Jinxi.lnk"), (Join-Path $StartMenu "Jinxi.lnk"))) {
      $Shortcut = $Shell.CreateShortcut($ShortcutPath)
      $Shortcut.TargetPath = $WScriptPath
      $Shortcut.Arguments = '"' + $LauncherPath + '"'
      $Shortcut.WorkingDirectory = $InstallRoot
      $Shortcut.IconLocation = "$IconPath,0"
      $Shortcut.Description = $ProductName
      $Shortcut.Save()
    }
  }

  if (-not $NoRegistry) {
    Write-InstallStatus "Registering uninstaller..."
    $UninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Jinxi"
    New-Item -Path $UninstallKey -Force | Out-Null
    $PowerShellPath = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
    $UninstallScript = Join-Path $InstallRoot "uninstall-jinxi.ps1"
    $UninstallCommand = '"' + $PowerShellPath + '" -NoProfile -ExecutionPolicy Bypass -File "' + $UninstallScript + '"'
    $QuietCommand = $UninstallCommand + ' -Quiet'
    New-ItemProperty -Path $UninstallKey -Name DisplayName -Value $ProductName -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $UninstallKey -Name DisplayVersion -Value $Version -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $UninstallKey -Name Publisher -Value "Jinxi" -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $UninstallKey -Name InstallLocation -Value $InstallRoot -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $UninstallKey -Name DisplayIcon -Value (Join-Path $InstallRoot "Jinxi.Server.exe") -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $UninstallKey -Name UninstallString -Value $UninstallCommand -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $UninstallKey -Name QuietUninstallString -Value $QuietCommand -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $UninstallKey -Name NoModify -Value 1 -PropertyType DWord -Force | Out-Null
    New-ItemProperty -Path $UninstallKey -Name NoRepair -Value 1 -PropertyType DWord -Force | Out-Null
  }

  $LogRoot = Split-Path -Parent $DataRoot
  New-Item -ItemType Directory -Path $LogRoot -Force | Out-Null
  @(
    "installed_at=$([DateTimeOffset]::Now.ToString('o'))"
    "version=$Version"
    "install_root=$InstallRoot"
    "data_root=$DataRoot"
  ) | Set-Content -LiteralPath (Join-Path $LogRoot "install.log") -Encoding UTF8

  Write-InstallStatus "Installation completed at $InstallRoot"
  if (-not $NoLaunch) {
    Start-Process -FilePath (Join-Path $env:SystemRoot "System32\wscript.exe") -ArgumentList @('"' + (Join-Path $InstallRoot "launch-jinxi.vbs") + '"')
  }
} finally {
  if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
}
