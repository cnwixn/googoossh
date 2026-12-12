$ErrorActionPreference = 'Stop'
$runtime = & (Join-Path $PSScriptRoot 'prepare-windows-runtime.ps1')
Write-Output "Portable VcXsrv ready: $($runtime.VcxDir)"
