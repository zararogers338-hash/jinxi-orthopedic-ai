param([int]$Port = 3000)
$ErrorActionPreference = "Stop"
$Root = [IO.Path]::GetFullPath((Split-Path -Parent $MyInvocation.MyCommand.Path))
$Listeners = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
foreach ($Listener in $Listeners) {
  $Process = Get-CimInstance Win32_Process -Filter "ProcessId=$($Listener.OwningProcess)"
  if ($Process.CommandLine -and $Process.CommandLine.Contains("src/server.ts")) {
    Stop-Process -Id $Listener.OwningProcess
    Write-Host "Stopped Jinxi PID $($Listener.OwningProcess) on port $Port"
  }
}
