$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Desktop = [Environment]::GetFolderPath("Desktop")
$ShortcutPath = Join-Path $Desktop "Jinxi Orthopedic AI.lnk"
$Shell = New-Object -ComObject WScript.Shell
$Shortcut = $Shell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = "powershell.exe"
$Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $Root 'start-jinxi.ps1')`""
$Shortcut.WorkingDirectory = $Root
$Shortcut.Description = "Start Jinxi Orthopedic AI Research Workbench"
$Shortcut.Save()
Write-Host "Created $ShortcutPath"
