# SPDX-License-Identifier: GPL-3.0-or-later
# 在 PowerPoint / WPS 放映中切换内置画笔或箭头，并输出一行 JSON 结果。
param(
  [ValidateSet('powerpoint', 'wps')][string]$App = 'powerpoint',
  [ValidateSet('pen', 'arrow')][string]$Action = 'pen',
  [int]$Pointer = 2
)

$ErrorActionPreference = 'Stop'

function Write-Result([string]$status, [string]$method, [string]$notice = '') {
  $payload = [ordered]@{ status = $status; method = $method; notice = $notice }
  Write-Output ($payload | ConvertTo-Json -Compress)
}

function Set-SlideshowPointer([string]$program, [int]$pointer) {
  $application = [Runtime.InteropServices.Marshal]::GetActiveObject($program)
  $view = $application.SlideShowWindows.Item(1).View
  $view.PointerType = $pointer
}

function Send-PenShortcut([string]$keys) {
  $shell = New-Object -ComObject WScript.Shell
  $activated = $false
  foreach ($title in @('WPS Office', 'WPS 演示', 'WPS Presentation', 'PowerPoint')) {
    try { if ($shell.AppActivate($title)) { $activated = $true; break } } catch { }
  }
  if (-not $activated) { throw '无法激活放映窗口' }
  Start-Sleep -Milliseconds 180
  $shell.SendKeys($keys)
}

$manual = if ($Action -eq 'arrow') {
  '请手动在放映窗口按 Ctrl+A 恢复箭头。'
} else {
  '请在放映窗口手动按 Ctrl+P 使用画笔，按 Ctrl+A 恢复箭头；Office 画笔的笔迹不会写入课堂批注数据。'
}

try {
  if ($App -eq 'powerpoint') {
    Set-SlideshowPointer 'PowerPoint.Application' $Pointer
    Write-Result 'ok' 'com'
    exit 0
  }

  $method = ''
  try {
    Set-SlideshowPointer 'Kwpp.Application' $Pointer
    $method = 'com'
  } catch {
    Send-PenShortcut $(if ($Action -eq 'pen') { '^p' } else { '^a' })
    $method = 'shortcut'
  }
  Write-Result 'ok' $method
} catch {
  $detail = $_.Exception.Message
  if ($detail) { Write-Error $detail -ErrorAction SilentlyContinue }
  Write-Result 'manual' '' $manual
}
