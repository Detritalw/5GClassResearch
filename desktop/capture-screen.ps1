param(
  [Parameter(Mandatory = $true)][int]$X,
  [Parameter(Mandatory = $true)][int]$Y,
  [Parameter(Mandatory = $true)][int]$Width,
  [Parameter(Mandatory = $true)][int]$Height,
  [Parameter(Mandatory = $true)][string]$Output
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FivegCaptureDpi {
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
'@
[void][FivegCaptureDpi]::SetThreadDpiAwarenessContext([IntPtr](-4))
Add-Type -AssemblyName System.Drawing
if ($Width -le 0 -or $Height -le 0) { throw '截屏范围无效' }
$bitmap = New-Object System.Drawing.Bitmap $Width, $Height
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
try {
  $graphics.CopyFromScreen($X, $Y, 0, 0, $bitmap.Size)
} finally {
  $graphics.Dispose()
}
try {
  $maxWidth = 2560
  if ($bitmap.Width -gt $maxWidth) {
    $scaledHeight = [int]($bitmap.Height * $maxWidth / $bitmap.Width)
    $scaled = New-Object System.Drawing.Bitmap $maxWidth, $scaledHeight
    $scaler = [System.Drawing.Graphics]::FromImage($scaled)
    try {
      $scaler.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $scaler.DrawImage($bitmap, 0, 0, $scaled.Width, $scaled.Height)
    } finally {
      $scaler.Dispose()
    }
    $bitmap.Dispose()
    $bitmap = $scaled
  }
  $bitmap.Save($Output, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  $bitmap.Dispose()
}