param(
  [switch]$Discover,
  [switch]$PlaceOffscreen,
  [switch]$PlaceVisible,
  [long]$Hwnd = 0,
  [int]$Width = 0,
  [int]$Height = 0,
  [int]$Fps = 15
)

$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'capture.cs') -ReferencedAssemblies System.Drawing,System.Core

$arguments = if ($Discover) {
  @('--discover')
} elseif ($PlaceOffscreen) {
  @('--place-offscreen')
} elseif ($PlaceVisible) {
  @('--place-visible')
} else {
  @('--hwnd', [string]$Hwnd, '--width', [string]$Width, '--height', [string]$Height, '--fps', [string]$Fps)
}
exit [X11WindowCapture]::Main($arguments)
