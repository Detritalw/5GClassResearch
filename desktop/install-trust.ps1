# SPDX-License-Identifier: GPL-3.0-or-later
# 在每台用户电脑上信任内部代码签名证书。需要以管理员身份运行。
# 建议用组策略/Intune 分发，而不是逐台手工执行。
param(
  [Parameter(Mandatory = $true)][string]$CerPath
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $CerPath)) { throw "找不到证书文件：$CerPath" }
$cert = Import-Certificate -FilePath $CerPath -CertStoreLocation 'Cert:\LocalMachine\Root'
$cert | Out-Null
Import-Certificate -FilePath $CerPath -CertStoreLocation 'Cert:\LocalMachine\TrustedPublisher' | Out-Null
Write-Host "已信任：$($cert.Subject)（Root + TrustedPublisher，本机所有用户）"
Write-Host '提示：已运行的安装器需重新启动；SmartScreen 的云端信誉与本地信任是两件事，见 docs/Windows安装包签名.md。'