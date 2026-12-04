# SPDX-License-Identifier: GPL-3.0-or-later
# 读取/安装/移除“应用自身签名证书”的本机信任。由桌面客户端以管理员权限调用。
# 只处理当前应用 exe 的签名证书，不接受任意证书路径或远程输入。
param(
  [ValidateSet('install', 'uninstall', 'status')][string]$Action = 'status',
  [string]$Exe,
  [string]$ResultPath
)

$ErrorActionPreference = 'Stop'

function Write-Result([hashtable]$data) {
  $json = $data | ConvertTo-Json -Compress
  if ($ResultPath) { Set-Content -LiteralPath $ResultPath -Value $json -Encoding UTF8 }
  else { Write-Output $json }
}

function Get-SignerCertificate {
  if (-not $Exe -or -not (Test-Path -LiteralPath $Exe)) { throw '找不到应用可执行文件' }
  $signature = Get-AuthenticodeSignature -FilePath $Exe
  if (-not $signature -or -not $signature.SignerCertificate) { throw '应用未签名，无法自动配置信任' }
  return $signature.SignerCertificate
}

function Get-NormalizedThumbprint($cert) {
  return ($cert.Thumbprint -replace '\s', '').ToUpperInvariant()
}

function Test-Trusted([string]$thumbprint) {
  $root = Get-ChildItem 'Cert:\LocalMachine\Root' | Where-Object { (($_.Thumbprint -replace '\s', '').ToUpperInvariant()) -eq $thumbprint }
  $publisher = Get-ChildItem 'Cert:\LocalMachine\TrustedPublisher' | Where-Object { (($_.Thumbprint -replace '\s', '').ToUpperInvariant()) -eq $thumbprint }
  return [bool]($root -and $publisher)
}

try {
  switch ($Action) {
    'status' {
      try {
        $cert = Get-SignerCertificate
        $thumbprint = Get-NormalizedThumbprint $cert
        Write-Result @{
          status = 'ok'; signed = $true; trusted = (Test-Trusted $thumbprint)
          subject = $cert.Subject; thumbprint = $thumbprint
          notAfter = $cert.NotAfter.ToString('yyyy-MM-dd')
        }
      } catch {
        Write-Result @{ status = 'ok'; signed = $false; trusted = $false; message = $_.Exception.Message }
      }
    }
    'install' {
      $cert = Get-SignerCertificate
      $thumbprint = Get-NormalizedThumbprint $cert
      $temp = [IO.Path]::GetTempFileName()
      try {
        [IO.File]::WriteAllBytes($temp, $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert))
        Import-Certificate -FilePath $temp -CertStoreLocation 'Cert:\LocalMachine\Root' | Out-Null
        Import-Certificate -FilePath $temp -CertStoreLocation 'Cert:\LocalMachine\TrustedPublisher' | Out-Null
      } finally {
        Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
      }
      Write-Result @{
        status = 'ok'; installed = $true; trusted = (Test-Trusted $thumbprint)
        subject = $cert.Subject; thumbprint = $thumbprint
        notAfter = $cert.NotAfter.ToString('yyyy-MM-dd')
      }
    }
    'uninstall' {
      $cert = Get-SignerCertificate
      $thumbprint = Get-NormalizedThumbprint $cert
      foreach ($store in @('Cert:\LocalMachine\Root', 'Cert:\LocalMachine\TrustedPublisher')) {
        Get-ChildItem $store | Where-Object { (($_.Thumbprint -replace '\s', '').ToUpperInvariant()) -eq $thumbprint } | Remove-Item -Force
      }
      Write-Result @{ status = 'ok'; removed = $true; trusted = (Test-Trusted $thumbprint); thumbprint = $thumbprint }
    }
  }
} catch {
  Write-Result @{ status = 'error'; message = $_.Exception.Message }
  exit 1
}