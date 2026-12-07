param(
  [Parameter(Mandatory = $true)][ValidateSet('prev', 'next', 'exit')][string]$Direction,
  [string]$App = ''
)
$ErrorActionPreference = 'Stop'
$changed = $false
$progs = if ($App -match 'POWERPNT') { @('PowerPoint.Application') } else { @('Kwpp.Application', 'KWPP.Application', 'WPP.Application', 'PowerPoint.Application') }
foreach ($prog in $progs) {
  try {
    $office = [Runtime.InteropServices.Marshal]::GetActiveObject($prog)
    try {
      $windows = $office.SlideShowWindows
      if ($windows -and $windows.Count -gt 0) {
        $view = $windows.Item(1).View
        if ($Direction -eq 'prev') { $view.Previous() } elseif ($Direction -eq 'next') { $view.Next() } else { $view.Exit() }
        if ($Direction -ne 'exit') {
          try { [Console]::WriteLine([int]$view.CurrentShowPosition) } catch {}
        }
        $changed = $true
        break
      }
    } catch {}
  } catch {}
}
if (-not $changed) { throw '无法切换放映页码' }