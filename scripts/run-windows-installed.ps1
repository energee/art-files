# The job has an outer timeout; this shorter watchdog leaves time for cleanup.
param([Parameter(Mandatory = $true)][string]$Executable)
$ErrorActionPreference = 'Stop'
$env:CAPTIVA_WINDOWS_EXE = (Get-Item -LiteralPath $Executable).FullName
$root = Join-Path ([System.IO.Path]::GetTempPath()) ("captiva-installed-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$env:CAPTIVA_WINDOWS_ROOT = $root
$output = Join-Path (Get-Location) 'out/webview2'
New-Item -ItemType Directory -Force -Path $output | Out-Null
$journey = if ($env:CAPTIVA_UPGRADE_INSTALLER) { 'upgrade' } else { 'installed' }
$driver = $null
try {
  $driver = Start-Process (Get-Command node).Source -ArgumentList 'scripts/check-windows-installed.mjs' `
    -NoNewWindow -PassThru -RedirectStandardOutput (Join-Path $output "$journey-stdout.log") `
    -RedirectStandardError (Join-Path $output "$journey-stderr.log")
  if (!$driver.WaitForExit(360000)) { throw 'Installed Windows journey exceeded six minutes' }
  Get-Content (Join-Path $output "$journey-stdout.log")
  Get-Content (Join-Path $output "$journey-stderr.log")
  if ($driver.ExitCode -ne 0) { throw "Installed Windows journey exited with $($driver.ExitCode)" }
} finally {
  if ($driver -and !$driver.HasExited) {
    & taskkill.exe /PID $driver.Id /T /F
    if ($LASTEXITCODE -ne 0) { Write-Warning "Could not terminate journey process $($driver.Id)" }
  }
  # Recover the owned app if Node crashed before its finally block. Never kill
  # another Captiva instance or every WebView2 process by executable name.
  $pidFile = Join-Path $root 'app-pid.txt'
  if (Test-Path -LiteralPath $pidFile) {
    $appId = [int](Get-Content -LiteralPath $pidFile -Raw)
    $owned = Get-CimInstance Win32_Process -Filter "ProcessId = $appId"
    if ($owned -and $owned.ExecutablePath -eq $env:CAPTIVA_WINDOWS_EXE -and $owned.ParentProcessId -eq $driver.Id) {
      & taskkill.exe /PID $appId /T /F
      if ($LASTEXITCODE -ne 0) { Write-Warning "Could not terminate installed process $appId" }
    }
  }
  # Some WebView2 subprocesses can outlive their parent. The random profile
  # path is our ownership marker; no shared user profile is read or removed.
  Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" | Where-Object {
    $_.CommandLine -and $_.CommandLine.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0
  } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Remove-Item Env:CAPTIVA_WINDOWS_ROOT -ErrorAction SilentlyContinue
  Remove-Item Env:CAPTIVA_WINDOWS_EXE -ErrorAction SilentlyContinue
  # Antivirus and WebView2 may release profile locks slightly after process exit.
  for ($attempt = 0; $attempt -lt 20; $attempt++) {
    try {
      Remove-Item -LiteralPath $root -Recurse -Force
      break
    } catch {
      if ($attempt -eq 19) { throw }
      Start-Sleep -Milliseconds 250
    }
  }
}
