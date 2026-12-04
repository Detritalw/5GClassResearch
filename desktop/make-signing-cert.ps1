# SPDX-License-Identifier: GPL-3.0-or-later
# 生成内部代码签名证书（自签名）。在 Windows PowerShell 中运行。
# 产出：5g-classroom-codesigning.cer（分发给用户电脑信任）与 .pfx（签名私钥，务必离线保管）。
param(
  [string]$Subject = "CN=5G Classroom (internal)",
  [int]$Years = 3,
  [string]$OutDir = (Join-Path $PSScriptRoot 'signing')
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

Write-Host '证书私钥将保存在本机当前用户证书库，并导出为 PFX。请设置 PFX 密码：'
$password = Read-Host -AsSecureString -Prompt 'PFX 密码'

$cert = New-SelfSignedCertificate `
  -Type CodeSigningCert `
  -Subject $Subject `
  -FriendlyName '5G Classroom code signing' `
  -CertStoreLocation 'Cert:\CurrentUser\My' `
  -NotAfter (Get-Date).AddYears($Years) `
  -KeyExportPolicy Exportable `
  -KeyUsage DigitalSignature `
  -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3')

$cerPath = Join-Path $OutDir '5g-classroom-codesigning.cer'
$pfxPath = Join-Path $OutDir '5g-classroom-codesigning.pfx'
Export-Certificate -Cert $cert -FilePath $cerPath | Out-Null
Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $password | Out-Null

Write-Host ''
Write-Host "证书主体（签名时 publisherName 必须与此一致）：$($cert.Subject)"
Write-Host "指纹：$($cert.Thumbprint)"
Write-Host "有效期至：$($cert.NotAfter.ToString('yyyy-MM-dd'))"
Write-Host "公开证书：$cerPath"
Write-Host "私钥 PFX：$pfxPath（不要提交到仓库，不要放入公开 CI）"
Write-Host ''
Write-Host '下一步：1) 用 install-trust.ps1 把 .cer 安装到用户电脑；2) 用 sign-files.ps1 或 electron-builder 签名。'