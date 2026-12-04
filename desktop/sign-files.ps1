# SPDX-License-Identifier: GPL-3.0-or-later
# 用内部代码签名证书签名一个或多个 exe。在 Windows PowerShell 中运行。
# 例：./sign-files.ps1 -Pfx .\signing\5g-classroom-codesigning.pfx -Files .\installer\5G-Classroom-Setup-0.1.0-x64.exe, .\out\5G Classroom-win32-x64\5GClassroom.exe
param(
  [Parameter(Mandatory = $true)][string[]]$Files,
  [string]$Pfx,
  [string]$PasswordPlain,
  [string]$Timestamp = 'http://timestamp.digicert.com'
)

$ErrorActionPreference = 'Stop'

if ($Pfx) {
  if (-not (Test-Path -LiteralPath $Pfx)) { throw "找不到 PFX：$Pfx" }
  $password = if ($PasswordPlain) { ConvertTo-SecureString $PasswordPlain -AsPlainText -Force } else { Read-Host -AsSecureString -Prompt 'PFX 密码' }
  $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2(
    (Resolve-Path -LiteralPath $Pfx).Path, $password,
    [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable
  )
} else {
  $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
    Where-Object { $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } |
    Sort-Object NotAfter -Descending |
    Select-Object -First 1
  if (-not $cert) { throw '当前用户证书库里没有可用的代码签名证书' }
}

foreach ($file in $Files) {
  if (-not (Test-Path -LiteralPath $file)) { throw "找不到文件：$file" }
  $signed = $null
  try {
    $signed = Set-AuthenticodeSignature -FilePath $file -Certificate $cert -TimestampServer $Timestamp -ErrorAction Stop
  } catch {
    Write-Warning "时间戳失败，改为不带时间戳签名：$($_.Exception.Message)"
    $signed = Set-AuthenticodeSignature -FilePath $file -Certificate $cert
  }
  if ($signed.Status -ne 'Valid') { throw "签名未生效：$file ($($signed.StatusMessage))" }
  $verify = Get-AuthenticodeSignature -FilePath $file
  Write-Host "已签名：$file · $($verify.SignerCertificate.Subject) · $($verify.Status)"
}

Write-Host '提示：签名后必须重新打包 zip，确保发布包内的 exe 也是签名版本。'