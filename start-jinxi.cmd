@echo off
setlocal EnableExtensions
title JINXI 2.0 Launcher

set "JINXI_ROOT=%~dp0"
set "JINXI_SCRIPT=%JINXI_ROOT%start-jinxi.ps1"
set "JINXI_POWERSHELL=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"

if not exist "%JINXI_SCRIPT%" (
  echo.
  echo [jinxi] STARTUP FAILED
  echo [jinxi] stage : locate launcher
  echo [jinxi] reason: start-jinxi.ps1 was not found next to this CMD file.
  echo [jinxi] path  : "%JINXI_SCRIPT%"
  echo [jinxi] fix   : extract the complete ZIP before starting the application.
  echo.
  pause
  endlocal
  exit /b 2
)

if not exist "%JINXI_POWERSHELL%" (
  echo.
  echo [jinxi] STARTUP FAILED
  echo [jinxi] stage : locate Windows PowerShell
  echo [jinxi] reason: Windows PowerShell was not found.
  echo [jinxi] path  : "%JINXI_POWERSHELL%"
  echo.
  pause
  endlocal
  exit /b 3
)

"%JINXI_POWERSHELL%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%JINXI_SCRIPT%" %*
set "JINXI_EXIT_CODE=%ERRORLEVEL%"

if not "%JINXI_EXIT_CODE%"=="0" (
  echo.
  echo ============================================================
  echo [jinxi] The launcher stopped with exit code %JINXI_EXIT_CODE%.
  echo [jinxi] Read the stage/reason/fix lines above for the cause.
  echo [jinxi] Detailed logs are in: "%JINXI_ROOT%logs"
  echo ============================================================
  echo.
  pause
)

endlocal & exit /b %JINXI_EXIT_CODE%
