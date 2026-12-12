param(
  [switch]$Show
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class X11WindowPlacement
{
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint flags);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    public static extern int GetSystemMetrics(int index);
}
"@

$proc = Get-Process -Name vcxsrv -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like 'VcXsrv Server*' } |
  Select-Object -First 1

if (-not $proc) {
  throw 'VcXsrv server window not found'
}

$rect = New-Object X11WindowPlacement+RECT
[X11WindowPlacement]::GetWindowRect($proc.MainWindowHandle, [ref]$rect) | Out-Null
$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top

if ($Show) {
  $x = 100
  $y = 100
} else {
  # SM_XVIRTUALSCREEN / SM_YVIRTUALSCREEN: keep the window outside every monitor.
  $virtualLeft = [X11WindowPlacement]::GetSystemMetrics(76)
  $virtualTop = [X11WindowPlacement]::GetSystemMetrics(77)
  $x = $virtualLeft - $width - 100
  $y = $virtualTop
}

# SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE
$flags = 0x0001 -bor 0x0004 -bor 0x0010
[X11WindowPlacement]::SetWindowPos($proc.MainWindowHandle, [IntPtr]::Zero, $x, $y, 0, 0, $flags) | Out-Null

Write-Output "VcXsrv window moved to $x,$y (${width}x${height})"
