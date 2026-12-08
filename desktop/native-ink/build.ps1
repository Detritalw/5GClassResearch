# SPDX-License-Identifier: GPL-3.0-or-later
# 构建 Windows 原生批注层。需要 .NET SDK（含 .NET Framework 4.8 目标包）或 Visual Studio Build Tools。
param(
  [string]$Configuration = 'Release',
  [string]$Output = (Join-Path $PSScriptRoot 'bin')
)

$ErrorActionPreference = 'Stop'
$project = Join-Path $PSScriptRoot 'NativeInk.csproj'
if (-not (Test-Path $project)) { throw "找不到 $project" }

$dotnet = Get-Command dotnet -ErrorAction SilentlyContinue
if ($dotnet) {
  & $dotnet.Source build $project -c $Configuration -o $Output
  if ($LASTEXITCODE -ne 0) { throw "dotnet build 失败，退出码 $LASTEXITCODE" }
} else {
  $msbuild = Get-Command msbuild -ErrorAction SilentlyContinue
  if (-not $msbuild) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path $vswhere) {
      $found = & $vswhere -latest -products * -requires Microsoft.Component.MSBuild -find 'MSBuild\**\Bin\MSBuild.exe' | Select-Object -First 1
      if ($found) { $msbuild = Get-Command $found }
    }
  }
  if (-not $msbuild) { throw '需要 .NET SDK 或 Visual Studio Build Tools 才能构建原生批注层。' }
  if (-not (Test-Path $Output)) { New-Item -ItemType Directory -Path $Output | Out-Null }
  & $msbuild.Source $project "/p:Configuration=$Configuration" "/p:OutDir=$Output\"
  if ($LASTEXITCODE -ne 0) { throw "msbuild 失败，退出码 $LASTEXITCODE" }
}

$exe = Join-Path $Output 'NativeInk.exe'
if (-not (Test-Path $exe)) { throw "构建完成但没有找到 $exe" }
$manifest = Join-Path $PSScriptRoot 'NativeInk.exe.manifest'
Copy-Item $manifest (Join-Path $Output 'NativeInk.exe.manifest') -Force
Write-Host "原生批注层已生成: $exe"
