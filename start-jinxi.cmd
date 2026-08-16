@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-jinxi.ps1" %*
endlocal
