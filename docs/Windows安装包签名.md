# Windows 安装包签名（内部证书方案）

适用场景：学校/单位统一管理的电脑，可以在每台电脑上信任一张**内部自签名代码签名证书**。这样安装器和程序会显示你的发布者名称，而不是“未知发布者”。

> 这不是 CA 证书：它不会建立 Microsoft SmartScreen 的云端信誉。受管电脑通过本地信任（或组策略关闭 SmartScreen）消除提示；不受管理的电脑仍需先安装证书。需要面向公众、零提示分发时，应改用 Azure Trusted Signing、SignPath 或 OV/EV 证书。

## 1. 生成证书（一次性，在 Windows 上）

```powershell
cd desktop
.\make-signing-cert.ps1                 # 默认 CN=5G Classroom (internal)，3 年
# 产出 desktop\signing\5g-classroom-codesigning.cer 与 .pfx
```

- `.cer`：公开部分，分发给用户电脑信任。
- `.pfx`：私钥，**绝不能提交到仓库或放进公开 CI**；离线保管，丢失后需重新生成并重新签名。
- 记下输出中的“证书主体”，签名配置里的 publisherName 必须与它完全一致。
- 证书过期前重新生成并重新签名；旧版本在过期后仍可运行，但新版本签名必须用新证书。

## 2. 在用户电脑上信任证书

以管理员身份运行，或通过组策略 / Intune 下发：

```powershell
.\install-trust.ps1 -CerPath .\signing\5g-classroom-codesigning.cer
```

等价的组策略位置：

- 计算机配置 → 策略 → Windows 设置 → 安全设置 → 公钥策略 → **受信任的发布者**（必需）
- 计算机配置 → 策略 → Windows 设置 → 安全设置 → 公钥策略 → **受信任的根证书颁发机构**（自签名证书需要）

部署顺序：先下发证书，再安装程序；已经打开的安装器需要重新启动。

## 3. 签名

### 方式 A：本地构建后签名（推荐先这样做）

```powershell
cd desktop
# 先构建（未签名）
npm run pack:win
npm run installer

# 签便携程序的 exe 和安装器；签完重新打 zip
.\sign-files.ps1 -Pfx .\signing\5g-classroom-codesigning.pfx -Files `
  ".\out\5G Classroom-win32-x64\5GClassroom.exe", `
  ".\installer\5G-Classroom-Setup-0.1.0-x64.exe"
# 时间戳失败时会自动退化为不带时间戳签名（自签名证书通常拿不到可信时间戳）
```

签名后重新压缩便携目录，保证 zip 内的 exe 也是签名版本。

### 方式 B：electron-builder 自动签名

`desktop/installer.js` 已支持标准的 electron-builder 凭据环境变量：

```powershell
$env:CSC_LINK = "C:\path\to\5g-classroom-codesigning.pfx"   # 或 base64
$env:CSC_KEY_PASSWORD = "PFX 密码"
npm run installer
```

它会先在 Windows 上签便携目录里的 exe，再由 electron-builder 签安装器。如果 electron-builder 对自签名证书的校验报错，改用方式 A 手工签安装器。

### 方式 C：GitHub Actions 自动签名

`release.yml` 已把 `CSC_LINK` / `CSC_KEY_PASSWORD` 作为 secrets 传入。把 PFX 的 base64 放进仓库 Secrets 后，打 tag 构建出的安装包会自动签名。公开仓库请先开启分支保护并限制 tag 推送权限；更严格的做法是使用自托管 Windows runner 或只在受控机器签名。

```powershell
# 生成 base64（单行）
[Convert]::ToBase64String([IO.File]::ReadAllBytes(".\signing\5g-classroom-codesigning.pfx")) | Set-Clipboard
```

## 3.1 客户端内一键信任（可选）

签名后的 Windows 客户端在“个人设置”页提供“本机信任证书”区块：

- 显示当前应用 exe 的签名证书主体、指纹、到期日和本机信任状态。
- “一键信任此证书（管理员）”会把**当前应用自身的签名证书**导入本机“受信任的根证书颁发机构”和“受信任的发布者”，弹出 UAC 由用户确认；取消授权不会修改任何状态。
- “移除信任”会从两个存储中删除该证书，不影响已安装的程序。
- 只接受当前 exe 的签名证书，不读取外部证书路径；开发模式（未打包）禁用该功能，避免误信任 Electron 自身的签名证书。

分布方式：受管电脑仍建议先用 GPO/Intune 下发证书，客户端按钮作为单机补装或排查入口。未签名的构建会显示“当前应用未签名”，按钮不可用。

## 4. 验证

```powershell
Get-AuthenticodeSignature ".\installer\5G-Classroom-Setup-0.1.0-x64.exe" | Format-List Status, SignerCertificate
# 或
signtool verify /pa /v ".\installer\5G-Classroom-Setup-0.1.0-x64.exe"
```

- `Status: Valid` 且发布者名称正确即为成功。
- 在已信任证书的电脑上，UAC 与安装器会显示发布者；未签名的会显示“未知发布者”。

## 5. SmartScreen 说明

- 本地信任解决“未知发布者”，但 SmartScreen 的“Windows 已保护你的电脑”取决于云端信誉。受管电脑可用组策略关闭 SmartScreen，或用 AppLocker/WDAC 放行该程序。
- 自签名证书无法积累公众信誉；面向公众的分发建议购买 OV/EV 证书或使用 Azure Trusted Signing / SignPath（开源项目可免费申请）。

## 6. 私钥安全

- PFX 只存放在受控机器与密码管理器中，不进入 Git、聊天记录或公开 CI 日志。
- `.gitignore` 已忽略 `desktop/signing/`、`*.pfx`、`*.cer`。
- 如果私钥可能泄露，立即作废证书、重新生成并在用户电脑更新信任。
