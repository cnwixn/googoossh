param(
  [int]$Port = 3000,
  [switch]$NoBrowser,
  [switch]$VisibleXServer
)

$ErrorActionPreference = 'Stop'

$projectDir = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectDir

$boundPorts = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port
if ($Port -in $boundPorts) {
  if ($PSBoundParameters.ContainsKey('Port')) { throw "Port $Port is already in use." }
  $Port = 3001..3010 | Where-Object { $_ -notin $boundPorts } | Select-Object -First 1
  if (-not $Port) { throw 'Ports 3000 through 3010 are in use. Choose an available port with -Port.' }
}

$runtime = & (Join-Path $PSScriptRoot 'prepare-windows-runtime.ps1')
$env:WIN32_CAPTURE_EXE = $runtime.Capture
$vcxDir = $runtime.VcxDir
$stateDir = Join-Path $env:LOCALAPPDATA 'googoossh'
& (Join-Path $PSScriptRoot 'install-plink.ps1') | Write-Host
$plinkPath = Join-Path $stateDir 'plink.exe'
$env:DATA_DIR = $stateDir

# Never reposition or stop another user's or another instance's X server.
$displayNumber = 0..99 | Where-Object { (6000 + $_) -notin $boundPorts } | Select-Object -First 1
if ($null -eq $displayNumber) { throw 'No free X11 display.' }
$env:X11_DISPLAY = "127.0.0.1:$displayNumber"
$vcxsrv = Join-Path $vcxDir 'vcxsrv.exe'
$windowStyle = if ($VisibleXServer) { 'Normal' } else { 'Hidden' }
$vcxProcess = Start-Process -FilePath $vcxsrv -WorkingDirectory $vcxDir -ArgumentList @(
  ":$displayNumber", '-screen', '0', '1440x900x24',
  '-listen', 'tcp', '-noreset', '-notrayicon', '-nodecoration'
) -WindowStyle $windowStyle -PassThru
$env:WIN32_XSERVER_PID = [string]$vcxProcess.Id

try {
$env:DISPLAY_SOURCE = 'win32'
$env:BIND_HOST = '127.0.0.1'
$env:DEMO_MODE = '0'
$env:WIN32_FPS = if ($env:WIN32_FPS) { $env:WIN32_FPS } else { '15' }
$env:VCXSRV_DIR = $vcxDir
$env:PLINK_PATH = $plinkPath
if (-not $env:KNOWN_HOSTS) { $env:KNOWN_HOSTS = Join-Path $stateDir 'known_hosts' }
$env:NODE_PATH = $runtime.Modules
$env:FFMPEG_PATH = $runtime.FFmpeg
$env:OPENSSH_PATH = Join-Path $runtime.SshDir 'ssh.exe'
$env:PATH = "$($runtime.SshDir);$vcxDir;$env:PATH"
$env:PORT = [string]$Port
$placement = if ($VisibleXServer) { '--place-visible' } else { '--place-offscreen' }
for ($attempt = 0; $attempt -lt 48; $attempt++) {
  if ($vcxProcess.HasExited) { throw "VcXsrv failed. Check $env:TEMP\VcXsrv.$displayNumber.log" }
  $probe = Start-Process -FilePath $runtime.Capture -ArgumentList $placement -WindowStyle Hidden -Wait -PassThru
  if ($probe.ExitCode -eq 0) { break }
  Start-Sleep -Milliseconds 250
}
if ($probe.ExitCode -ne 0) { throw 'Could not position the VcXsrv display window.' }

Write-Host ''
Write-Host "VcXsrv:  $vcxDir"
Write-Host "Plink:   $plinkPath"
Write-Host "Display: $env:X11_DISPLAY (captured with PrintWindow)"
$url = "http://127.0.0.1:$Port"
Write-Host "Open:    $url"
Write-Host ''

if (-not $NoBrowser) {
  $browserCommand = @"
for (`$attempt = 0; `$attempt -lt 20; `$attempt++) {
  try {
    if ((Invoke-RestMethod -Uri '${url}healthz' -TimeoutSec 1).ok) {
      Start-Process '$url'
      break
    }
  } catch {
    Start-Sleep -Milliseconds 250
  }
}
"@
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($browserCommand))
  Start-Process -FilePath 'powershell.exe' -ArgumentList @(
    '-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', $encoded
  ) -WindowStyle Hidden | Out-Null
}

  & $runtime.Node server.js
  if ($LASTEXITCODE -ne 0) { throw "Server exited with code $LASTEXITCODE" }
} finally {
  if (!$vcxProcess.HasExited) { $vcxProcess.Kill() }
  $vcxProcess.Dispose()
}
