[CmdletBinding()]
param(
  [string]$Version = "2.0.0",
  [string]$OutputDirectory = "",
  [switch]$SkipVerification
)

$ErrorActionPreference = "Stop"
$Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $Root "dist" }
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
$Architecture = "windows-x64"
$PortableName = "Jinxi-v$Version-$Architecture"
$PortableRoot = Join-Path $OutputDirectory $PortableName
$PortableZip = Join-Path $OutputDirectory "$PortableName-portable.zip"
$InstallerExe = Join-Path $OutputDirectory "$PortableName-setup.exe"
$SourceName = "jinxi-orthopedic-ai-$Version"
$SourceZip = Join-Path $OutputDirectory "$SourceName-source.zip"

function Invoke-Checked([scriptblock]$Command, [string]$Label) {
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$Label failed with exit code $LASTEXITCODE" }
}

function Reset-Directory([string]$Path) {
  if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Recurse -Force }
  New-Item -ItemType Directory -Path $Path -Force | Out-Null
}

New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$BunCommand = Get-Command bun -ErrorAction Stop
$Bun = $BunCommand.Source
if ([IO.Path]::GetExtension($Bun) -ieq ".ps1") {
  $WrappedBun = Join-Path (Split-Path -Parent $Bun) "node_modules\bun\bin\bun.exe"
  if (-not (Test-Path -LiteralPath $WrappedBun -PathType Leaf)) { throw "Bun wrapper target was not found: $WrappedBun" }
  $Bun = $WrappedBun
}
if ($Bun -match '[^\x00-\x7F]') {
  $AsciiBunRoot = Join-Path $env:SystemRoot "Temp\JinxiBunBuild"
  New-Item -ItemType Directory -Path $AsciiBunRoot -Force | Out-Null
  $AsciiBun = Join-Path $AsciiBunRoot "bun.exe"
  Copy-Item -LiteralPath $Bun -Destination $AsciiBun -Force
  if ((Get-Item -LiteralPath $AsciiBun).Length -lt 1MB) { throw "Copied Bun executable is unexpectedly small." }
  $Bun = $AsciiBun
}

if (-not $SkipVerification) {
  Push-Location $Root
  try {
    Invoke-Checked { & $Bun install --frozen-lockfile } "bun install"
    Invoke-Checked { & $Bun x tsc --noEmit } "TypeScript verification"
    Invoke-Checked { & $Bun test } "unit tests"
    Invoke-Checked { & $Bun run test:e2e } "end-to-end tests"
    Invoke-Checked { & $Bun run check } "bundle checks"
  } finally { Pop-Location }
}

Reset-Directory $PortableRoot
$ServerExe = Join-Path $PortableRoot "Jinxi.Server.exe"
$IconPath = Join-Path $Root "assets\jinxi.ico"
if (-not (Test-Path -LiteralPath $IconPath)) { throw "Windows icon is missing: $IconPath" }
$FileVersion = (($Version -split '[^0-9]+' | Where-Object { $_ -ne '' }) + @('0','0','0','0'))[0..3] -join '.'

Push-Location $Root
try {
  Invoke-Checked {
    & $Bun build --compile --minify --windows-hide-console "--windows-icon=$IconPath" '--windows-title=Jinxi Orthopedic AI' '--windows-publisher=Jinxi' "--windows-version=$FileVersion" '--windows-description=Jinxi Orthopedic AI Research Workbench' src/server.ts "--outfile=$ServerExe"
  } "standalone executable build"
} finally { Pop-Location }

foreach ($Directory in @("web", "packages", "schemas")) {
  Copy-Item -LiteralPath (Join-Path $Root $Directory) -Destination (Join-Path $PortableRoot $Directory) -Recurse -Force
}
Copy-Item -LiteralPath (Join-Path $Root "README.md") -Destination $PortableRoot -Force
Copy-Item -LiteralPath (Join-Path $Root "SECURITY.md") -Destination $PortableRoot -Force
Copy-Item -LiteralPath (Join-Path $Root "installer\launch-jinxi.vbs") -Destination $PortableRoot -Force
Copy-Item -LiteralPath (Join-Path $Root "installer\uninstall-jinxi.ps1") -Destination $PortableRoot -Force

$ManifestPath = Join-Path $PortableRoot "RELEASE-MANIFEST.sha256"
Get-ChildItem -LiteralPath $PortableRoot -File -Recurse | Where-Object { $_.FullName -ne $ManifestPath } | Sort-Object FullName | ForEach-Object {
  $Relative = $_.FullName.Substring($PortableRoot.Length + 1).Replace('\', '/')
  $Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash
  "$Hash *$Relative"
} | Set-Content -LiteralPath $ManifestPath -Encoding ASCII

if (Test-Path -LiteralPath $PortableZip) { Remove-Item -LiteralPath $PortableZip -Force }
Compress-Archive -LiteralPath $PortableRoot -DestinationPath $PortableZip -CompressionLevel Optimal

$SourceStage = Join-Path ([IO.Path]::GetTempPath()) ("JinxiSource-" + [guid]::NewGuid().ToString("N"))
$SourceRoot = Join-Path $SourceStage $SourceName
New-Item -ItemType Directory -Path $SourceRoot -Force | Out-Null
try {
  $RoboArgs = @(
    $Root, $SourceRoot, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP',
    '/XD', '.git', 'node_modules', 'data', '.check', 'build', 'dist', 'release', 'jinxi-orthopedic-ai',
    '/XF', '*.sqlite', '*.sqlite-shm', '*.sqlite-wal', '*.log', '*.pid', '*.exe', '*.zip'
  )
  & robocopy @RoboArgs | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Source staging failed with robocopy exit code $LASTEXITCODE" }
  if (Test-Path -LiteralPath $SourceZip) { Remove-Item -LiteralPath $SourceZip -Force }
  Compress-Archive -LiteralPath $SourceRoot -DestinationPath $SourceZip -CompressionLevel Optimal
} finally {
  if (Test-Path -LiteralPath $SourceStage) { Remove-Item -LiteralPath $SourceStage -Recurse -Force }
}

$IExpress = Join-Path $env:SystemRoot "System32\iexpress.exe"
if (-not (Test-Path -LiteralPath $IExpress)) { throw "IExpress is not available on this Windows system." }
$IexStage = Join-Path $env:SystemRoot ("Temp\JXI" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $IexStage -Force | Out-Null
Write-Host "IExpress stage: $IexStage"
$IexZip = Join-Path $IexStage (Split-Path -Leaf $PortableZip)
Copy-Item -LiteralPath $PortableZip -Destination $IexZip -Force
Copy-Item -LiteralPath (Join-Path $Root "installer\install.ps1") -Destination $IexStage -Force
Copy-Item -LiteralPath (Join-Path $Root "installer\install.cmd") -Destination $IexStage -Force
$IexOutput = Join-Path $IexStage (Split-Path -Leaf $InstallerExe)
$SedPath = Join-Path $IexStage "jinxi.sed"
$ZipLeaf = Split-Path -Leaf $IexZip
$SetupLeaf = Split-Path -Leaf $IexOutput
$Sed = @"
[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=0
HideExtractAnimation=1
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=%InstallPrompt%
DisplayLicense=
FinishMessage=%FinishMessage%
TargetName=$IexOutput
FriendlyName=Jinxi Orthopedic AI $Version Setup
AppLaunched=install.cmd
PostInstallCmd=<None>
AdminQuietInstCmd=install.cmd /quiet
UserQuietInstCmd=install.cmd /quiet
SourceFiles=SourceFiles
[Strings]
InstallPrompt=Install Jinxi Orthopedic AI $Version for this Windows user?
FinishMessage=Jinxi Orthopedic AI installation completed.
FILE0="$ZipLeaf"
FILE1="install.ps1"
FILE2="install.cmd"
[SourceFiles]
SourceFiles0=$IexStage\
[SourceFiles0]
%FILE0%=
%FILE1%=
%FILE2%=
"@
$Sed | Set-Content -LiteralPath $SedPath -Encoding ASCII
$IExpressProcess = Start-Process -FilePath $IExpress -ArgumentList @('/N', '/Q', $SedPath) -Wait -PassThru
if (-not (Test-Path -LiteralPath $IexOutput -PathType Leaf)) { throw "IExpress did not create the setup executable (exit code $($IExpressProcess.ExitCode))." }
Copy-Item -LiteralPath $IexOutput -Destination $InstallerExe -Force

$Artifacts = @($SourceZip, $PortableZip, $InstallerExe)
$ArtifactManifest = Join-Path $OutputDirectory "SHA256SUMS.txt"
$Artifacts | ForEach-Object {
  $Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $_).Hash
  "$Hash *$(Split-Path -Leaf $_)"
} | Set-Content -LiteralPath $ArtifactManifest -Encoding ASCII

Write-Host "Source:    $SourceZip"
Write-Host "Portable:  $PortableZip"
Write-Host "Installer: $InstallerExe"
Write-Host "Hashes:    $ArtifactManifest"
