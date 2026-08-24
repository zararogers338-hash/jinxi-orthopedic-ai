@echo off
setlocal
if /I "%~1"=="/quiet" (
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Quiet
) else (
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
)
exit /b %errorlevel%
