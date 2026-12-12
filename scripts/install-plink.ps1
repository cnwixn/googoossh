param(
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility')

$version = '0.85'
$expectedHash = '969F36879D5716AA1A9811F43A6A6510E8F08372DBEB9695B810B9C776F39C75'
$bundledPlink = Join-Path (Split-Path -Parent $PSScriptRoot) "vendor\windows\plink-$version-x64.exe"
$dir = Join-Path $env:LOCALAPPDATA 'googoossh'
$exe = Join-Path $dir 'plink.exe'

if ((Test-Path $exe) -and -not $Force) {
  $hash = (Get-FileHash $exe -Algorithm SHA256).Hash
  if ($hash -eq $expectedHash) {
    Write-Output "Plink already installed: $exe"
    exit 0
  }
}

New-Item -ItemType Directory -Force -Path $dir | Out-Null
$temp = "$exe.$([Guid]::NewGuid()).tmp"

if (-not (Test-Path -LiteralPath $bundledPlink -PathType Leaf)) {
  throw "Bundled Plink missing: $bundledPlink"
}

Write-Output "Using bundled Plink $version."
Copy-Item -LiteralPath $bundledPlink -Destination $temp -Force

$hash = (Get-FileHash $temp -Algorithm SHA256).Hash
if ($hash -ne $expectedHash) {
  Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
  throw "Plink hash mismatch. Expected $expectedHash, got $hash"
}

Move-Item -Force -Path $temp -Destination $exe
Write-Output "Plink installed: $exe"
