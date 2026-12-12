$ErrorActionPreference = 'Stop'

& (Join-Path $PSScriptRoot 'prepare-windows-runtime.ps1') | Out-Null
& (Join-Path $PSScriptRoot 'install-plink.ps1')

Write-Output 'Windows native dependencies are installed.'
