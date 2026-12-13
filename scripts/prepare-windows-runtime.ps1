$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility')
Add-Type -AssemblyName System.IO.Compression.FileSystem

$bundle = Join-Path (Split-Path -Parent $PSScriptRoot) 'vendor\windows'
$manifestPath = Join-Path $bundle 'runtime.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
  throw "Windows runtime manifest missing: $manifestPath. Use the complete offline project bundle."
}

$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$cache = Join-Path $env:LOCALAPPDATA 'googoossh\runtime'
New-Item -ItemType Directory -Force -Path $cache | Out-Null

function Install-Archive($asset) {
  $archive = Join-Path $bundle $asset.file
  if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
    throw "Required offline component missing: $archive"
  }

  $directory = [IO.Path]::GetFileNameWithoutExtension($asset.file)
  $destination = Join-Path $cache "$directory-$($asset.sha256.Substring(0, 12))"
  $required = @($asset.entry) + @($asset.required)
  $missing = @($required | Where-Object { $_ -and !(Test-Path -LiteralPath (Join-Path $destination $_) -PathType Leaf) })
  if (!$missing.Count) {
    return $destination
  }

  $hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
  if ($hash -ne $asset.sha256) {
    throw "SHA-256 verification failed for $archive"
  }

  Write-Host "Preparing $($asset.file) from the offline bundle..."
  $staging = Join-Path (Get-Item -LiteralPath $cache).FullName ("extract-" + [Guid]::NewGuid())
  try {
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $staging)
    foreach ($item in $required) {
      if ($item -and !(Test-Path -LiteralPath (Join-Path $staging $item) -PathType Leaf)) {
        throw "The archive did not contain $item"
      }
    }
    if (Test-Path -LiteralPath $destination) {
      $stillMissing = @($missing | Where-Object { !(Test-Path -LiteralPath (Join-Path $destination $_) -PathType Leaf) })
      if (!$stillMissing.Count) { return $destination }
      [IO.Directory]::Move($destination, "$destination.incomplete-$([Guid]::NewGuid())")
    }
    # A scanner may still hold newly extracted executables on first launch.
    for ($attempt = 0; ; $attempt++) {
      try {
        [IO.Directory]::Move($staging, $destination)
        break
      } catch [IO.IOException], [UnauthorizedAccessException] {
        if (Test-Path -LiteralPath (Join-Path $destination $asset.entry) -PathType Leaf) { break }
        if ($attempt -ge 10) { throw }
        Start-Sleep -Milliseconds 250
      }
    }
  } finally {
    if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
  }
  return $destination
}

$runtime = Install-Archive $manifest.runtime
$ffmpeg = Install-Archive $manifest.ffmpeg
$vcxsrv = Install-Archive $manifest.vcxsrv

[pscustomobject]@{
  VcxDir = $vcxsrv
  Node = Join-Path $runtime 'node.exe'
  Modules = Join-Path $runtime 'node_modules'
  Capture = Join-Path $runtime 'capture.exe'
  SshDir = Join-Path $runtime 'openssh'
  FFmpeg = Join-Path $ffmpeg 'ffmpeg.exe'
}
