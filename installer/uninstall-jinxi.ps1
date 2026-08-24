[CmdletBinding()]
param(
  [string]$InstallRoot = (Split-Path -Parent $MyInvocation.MyCommand.Path),
  [string]$DataRoot = (Join-Path $env:LOCALAPPDATA "Jinxi\data"),
  [switch]$RemoveData,
  [switch]$Quiet,
  [switch]$Synchronous,
  [switch]$NoShortcuts,
  [switch]$NoRegistry
)

$ErrorActionPreference = "Stop"
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot)
$DataRoot = [IO.Path]::GetFullPath($DataRoot)
$ProgramsBase = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA "Programs"))
$ProgramsPrefix = $ProgramsBase.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
if (-not $InstallRoot.StartsWith($ProgramsPrefix, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing unsafe install path: $InstallRoot"
}

function Write-UninstallStatus([string]$Message) {
  if (-not $Quiet) { Write-Host "[Jinxi] $Message" }
}

$ExpectedExe = [IO.Path]::GetFullPath((Join-Path $InstallRoot "Jinxi.Server.exe"))
Get-Process -Name "Jinxi.Server" -ErrorAction SilentlyContinue | ForEach-Object {
  try {
    if ([string]::Equals([IO.Path]::GetFullPath($_.Path), $ExpectedExe, [StringComparison]::OrdinalIgnoreCase)) {
      Stop-Process -Id $_.Id -Force -ErrorAction Stop
      $_ | Wait-Process -Timeout 10 -ErrorAction SilentlyContinue
    }
  } catch {}
}

if (-not $NoShortcuts) {
  $DesktopShortcut = Join-Path ([Environment]::GetFolderPath("Desktop")) "Jinxi.lnk"
  $StartMenu = Join-Path ([Environment]::GetFolderPath("Programs")) "Jinxi"
  if (Test-Path -LiteralPath $DesktopShortcut) { Remove-Item -LiteralPath $DesktopShortcut -Force }
  if (Test-Path -LiteralPath $StartMenu) { Remove-Item -LiteralPath $StartMenu -Recurse -Force }
}

if (-not $NoRegistry) {
  $UninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Jinxi"
  if (Test-Path $UninstallKey) { Remove-Item -Path $UninstallKey -Recurse -Force }
}

$CleanupLines = @(
  '$ErrorActionPreference = "Stop"'
  '$target = ' + (ConvertTo-Json $InstallRoot -Compress)
  '$base = ' + (ConvertTo-Json $ProgramsBase -Compress)
  '$target = [IO.Path]::GetFullPath($target)'
  '$base = [IO.Path]::GetFullPath($base)'
  '$prefix = $base.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar'
  'if (-not $target.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw "Unsafe cleanup path" }'
  'Set-Location -LiteralPath ([IO.Path]::GetTempPath())'
  'Start-Sleep -Milliseconds 500'
  'if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }'
)
if ($RemoveData) {
  $ExpectedData = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA "Jinxi\data"))
  if (-not [string]::Equals($DataRoot, $ExpectedData, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing non-default data removal path: $DataRoot"
  }
  $CleanupLines += '$data = ' + (ConvertTo-Json $DataRoot -Compress)
  $CleanupLines += 'if (Test-Path -LiteralPath $data) { Remove-Item -LiteralPath $data -Recurse -Force }'
}

$Cleanup = $CleanupLines -join [Environment]::NewLine
if ($Synchronous) {
  & ([scriptblock]::Create($Cleanup))
} else {
  $Bytes = [Text.Encoding]::Unicode.GetBytes($Cleanup)
  $Encoded = [Convert]::ToBase64String($Bytes)
  Start-Process -FilePath (Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe") -WindowStyle Hidden -ArgumentList @("-NoProfile", "-EncodedCommand", $Encoded) | Out-Null
}

Write-UninstallStatus "Jinxi was removed. Local research data was $(if ($RemoveData) {'removed'} else {'preserved'})."
