param(
  [int]$Port = 3000,
  [switch]$NoBrowser,
  [switch]$VisibleXServer
)

$ErrorActionPreference = 'Stop'

$projectDir = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectDir

$runtime = & (Join-Path $PSScriptRoot 'prepare-windows-runtime.ps1')
$jobLibrary = Join-Path $projectDir 'vendor\windows\WindowsJob.dll'
if ((Get-FileHash -LiteralPath $jobLibrary).Hash -ne '6285C5F600070E465DE93FF80981218682F5BE2CDC9CC334D445786CA652B9D0') {
  throw 'WindowsJob.dll failed verification. Extract the complete Windows bundle again.'
}
[void][Reflection.Assembly]::Load([IO.File]::ReadAllBytes($jobLibrary))
$env:WIN32_CAPTURE_EXE = $runtime.Capture
$vcxDir = $runtime.VcxDir
$stateDir = Join-Path $env:LOCALAPPDATA 'googoossh'
& (Join-Path $PSScriptRoot 'install-plink.ps1') | Write-Host
$plinkPath = Join-Path $stateDir 'plink.exe'
$env:DATA_DIR = $stateDir

function Get-ListeningPorts {
  [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port
}

function Start-SharedDisplay {
  $placement = if ($VisibleXServer) { '--place-visible' } else { '--place-offscreen' }
  $failures = 0
  for ($n = 0; $n -le 99; $n++) {
    # Same short-lived loopback reservation as lib/native-display.js. Released
    # automatically on process death, even before VcXsrv starts listening.
    $lease = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, (16000 + $n))
    $lease.ExclusiveAddressUse = $true
    try {
      try { $lease.Start() } catch [Net.Sockets.SocketException] { continue }
      if ((6000 + $n) -in (Get-ListeningPorts)) { continue }
      $arguments = ":$n -screen 0 1440x900x24 -listen tcp -noreset -notrayicon -nodecoration -silent-dup-error"
      $x = $job.Start((Join-Path $vcxDir 'vcxsrv.exe'), $arguments, $vcxDir, !$VisibleXServer)
      $env:WIN32_XSERVER_PID = [string]$x.Id
      $env:X11_DISPLAY = "127.0.0.1:$n"
      for ($attempt = 0; $attempt -lt 48 -and !$x.HasExited; $attempt++) {
        if ((6000 + $n) -in (Get-ListeningPorts)) {
          $probe = Start-Process -FilePath $runtime.Capture -ArgumentList $placement -WindowStyle Hidden -Wait -PassThru
          if ($probe.ExitCode -eq 0 -and !$x.HasExited) { return $x }
        }
        Start-Sleep -Milliseconds 250
      }
      if (!$x.HasExited) { $x.Kill(); $x.WaitForExit() }
      $x.Dispose()
      if (++$failures -ge 3) { throw "VcXsrv failed on three displays. Check $env:TEMP\VcXsrv.$n.log" }
    } finally {
      $lease.Stop()
    }
  }
  throw 'No free X11 display.'
}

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
$job = [WindowsJob]::new()
try {
  $vcxProcess = Start-SharedDisplay
  # Serialize HTTP port choice until Node binds, including double-click launches.
  $startup = [Threading.Mutex]::new($false, 'Local\googoossh-http-start')
  try {
    try { $locked = $startup.WaitOne(30000) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw 'Another launcher is still starting.' }
    $ports = Get-ListeningPorts
    if ($Port -in $ports) {
      if ($PSBoundParameters.ContainsKey('Port')) { throw "Port $Port is already in use." }
      $Port = 3001..3010 | Where-Object { $_ -notin $ports } | Select-Object -First 1
      if (!$Port) { throw 'Ports 3000 through 3010 are in use. Choose an available port with -Port.' }
    }
    $env:PORT = [string]$Port
    $url = "http://127.0.0.1:$Port"
    $server = $job.Start($runtime.Node, 'server.js', $projectDir, $false)
    for ($attempt = 0; $attempt -lt 100; $attempt++) {
      if ($server.HasExited) { throw "Server exited with code $($server.ExitCode)" }
      if ($Port -in (Get-ListeningPorts)) { break }
      Start-Sleep -Milliseconds 150
    }
    if (!(Invoke-RestMethod -Uri "$url/healthz" -TimeoutSec 5).ok) { throw 'Server startup failed.' }
  } finally {
    if ($locked) { $startup.ReleaseMutex() }
    $startup.Dispose()
  }

  Write-Host "Display: $env:X11_DISPLAY (captured with PrintWindow)"
  Write-Host "Open:    $url"
  if (!$NoBrowser) {
    try { Start-Process $url } catch { Write-Warning "Open $url in your browser." }
  }
  while (!$server.WaitForExit(500)) {
    if ($vcxProcess.HasExited) { throw 'The shared X server exited unexpectedly.' }
  }
  if ($server.ExitCode -ne 0) { throw "Server exited with code $($server.ExitCode)" }
} finally {
  $job.Dispose()
  foreach ($child in @($server, $vcxProcess)) {
    if ($child) { [void]$child.WaitForExit(5000); $child.Dispose() }
  }
}
