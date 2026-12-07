$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class ClassroomWindows {
  public delegate bool Visit(IntPtr w, IntPtr p);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
  [StructLayout(LayoutKind.Sequential)] public struct MON { public int Size; public RECT Screen, Work; public int Flags; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(Visit f, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr w);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr w);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr w, out RECT r);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr w, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr w, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr w, uint flags);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MON r);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr w, int a, out int n, int size);
  public static IntPtr[] Windows() { var r=new List<IntPtr>(); EnumWindows((w,x)=>{r.Add(w);return true;},IntPtr.Zero); return r.ToArray(); }
  public static bool Cloaked(IntPtr w) { int n; return DwmGetWindowAttribute(w,14,out n,4)==0 && n!=0; }
  public static string Text(IntPtr w, bool cls) { var s=new StringBuilder(512); if(cls)GetClassName(w,s,s.Capacity);else GetWindowText(w,s,s.Capacity);return s.ToString(); }
}
'@
[void][ClassroomWindows]::SetThreadDpiAwarenessContext([IntPtr](-4))
$script:officeCache = @{}
function Get-OfficeApp([string]$app) {
  if ($script:officeCache.ContainsKey($app)) { return $script:officeCache[$app] }
  $progs = if ($app -match 'POWERPNT') { @('PowerPoint.Application') } else { @('Kwpp.Application','KWPP.Application','WPP.Application') }
  foreach ($prog in $progs) {
    try {
      $office = [Runtime.InteropServices.Marshal]::GetActiveObject($prog)
      if ($office) { $script:officeCache[$app] = $office; return $office }
    } catch {}
  }
  return $null
}
function Get-SlidePage([string]$app) {
  $office = Get-OfficeApp $app
  if (!$office) { return 0 }
  try {
    try {
      $windows = $office.SlideShowWindows
      if ($windows -and $windows.Count -gt 0) {
        $position = [int]$windows.Item(1).View.CurrentShowPosition
        if ($position -gt 0) { return $position }
      }
    } catch {}
    try {
      $activePres = $office.ActivePresentation
      if ($activePres -and $activePres.SlideShowWindow) {
        $position = [int]$activePres.SlideShowWindow.View.CurrentShowPosition
        if ($position -gt 0) { return $position }
      }
    } catch {}
    try {
      $presentations = $office.Presentations
      if ($presentations -and $presentations.Count -gt 0 -and $presentations.Item(1).SlideShowWindow) {
        $position = [int]$presentations.Item(1).SlideShowWindow.View.CurrentShowPosition
        if ($position -gt 0) { return $position }
      }
    } catch {}
    return 0
  } catch {
    $script:officeCache.Remove($app)
    return 0
  }
}
$deck = $env:FIVEG_DECK
$owner = [IntPtr]([long]$env:FIVEG_OWNER)
$last = ''
while ($owner -eq [IntPtr]::Zero -or [ClassroomWindows]::IsWindow($owner)) {
  $best = $null
  $foreground = [ClassroomWindows]::GetForegroundWindow()
  $officeProcesses = @{}
  foreach ($proc in @(Get-Process -Name POWERPNT,wpp -ErrorAction SilentlyContinue)) { $officeProcesses[[uint32]$proc.Id] = $proc.ProcessName }
  foreach ($hwnd in [ClassroomWindows]::Windows()) {
    if (![ClassroomWindows]::IsWindowVisible($hwnd) -or [ClassroomWindows]::IsIconic($hwnd) -or [ClassroomWindows]::Cloaked($hwnd)) { continue }
    [uint32]$windowPid = 0
    [void][ClassroomWindows]::GetWindowThreadProcessId($hwnd,[ref]$windowPid)
    $app = $officeProcesses[$windowPid]
    if (!$app) { continue }
    $cls = [ClassroomWindows]::Text($hwnd,$true)
    $title = [ClassroomWindows]::Text($hwnd,$false)
    if ($title -and $deck -and $title.IndexOf($deck,[StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
    $rect = New-Object ClassroomWindows+RECT
    if (![ClassroomWindows]::GetWindowRect($hwnd,[ref]$rect)) { continue }
    $info = New-Object ClassroomWindows+MON
    $info.Size = [Runtime.InteropServices.Marshal]::SizeOf($info)
    if (![ClassroomWindows]::GetMonitorInfo([ClassroomWindows]::MonitorFromWindow($hwnd,2),[ref]$info)) { continue }
    $r = $info.Screen
    $fills = [Math]::Abs($rect.L-$r.L) -le 20 -and [Math]::Abs($rect.T-$r.T) -le 20 -and [Math]::Abs($rect.R-$r.R) -le 20 -and [Math]::Abs($rect.B-$r.B) -le 20
    $slideWindow = $cls -match '^(PPTFrameClass|PaneClassDC|screenClass)$|slide.?show|wpp.*present|present.*wpp'
    if (!$fills -or (!$slideWindow -and $title -notmatch 'Slide Show|放映|演示放映')) { continue }
    $best = @{ active=$true; x=$r.L; y=$r.T; width=$r.R-$r.L; height=$r.B-$r.T; handle=$hwnd.ToInt64(); app=$app }
    if ($hwnd -eq $foreground) { break }
  }
  if (!$best) { $best = @{ active=$false } } elseif ($best.active) { $best.page = Get-SlidePage $best.app }
  $next = ConvertTo-Json -Compress -InputObject $best
  if ($next -ne $last) { [Console]::WriteLine($next); $last=$next }
  Start-Sleep -Milliseconds $(if ($best.active) { 250 } else { 600 })
}
