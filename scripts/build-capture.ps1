$ErrorActionPreference = 'Stop'

$projectDir = Split-Path -Parent $PSScriptRoot
$source = Join-Path $projectDir 'win\capture.cs'
$output = Join-Path $projectDir 'win\capture.exe'

if (-not (Test-Path $source)) {
  throw "Missing capture source: $source"
}

if (
  (Test-Path $output) -and
  ((Get-Item $output).LastWriteTime -ge (Get-Item $source).LastWriteTime)
) {
  Write-Output "Capture helper up to date: $output"
  exit 0
}

$cscCandidates = @(
  'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe',
  'C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe'
) | Where-Object { Test-Path $_ }

if (-not $cscCandidates) {
  throw 'Could not find the .NET Framework C# compiler (csc.exe).'
}

$csc = @($cscCandidates)[0]
Write-Output "Compiling capture helper with $csc ..."
& $csc /nologo /target:exe /optimize+ "/out:$output" /r:System.Drawing.dll $source

if ($LASTEXITCODE -ne 0 -or -not (Test-Path $output)) {
  throw "C# compilation failed (exit $LASTEXITCODE)"
}

Write-Output "Capture helper built: $output"
