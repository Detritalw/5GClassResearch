# 第三方来源与许可

本原型的终端布局、侧栏选中标记、圆角弹窗样式和 Coral 深浅配色，移植自 Blora Agent 自有 TUI，使用 JavaScript 重新实现。

- 原项目：Blora Agent（上游档案未包含在本仓库中）。
- 原作者：Copyright (C) 2026 Blora Agent contributors。
- 许可证：GNU General Public License v3.0 or later（`GPL-3.0-or-later`）。许可全文见 [LICENSE](LICENSE)。
- 参考文件：`crates/blora-tui/src/theme.rs`、`crates/blora-tui/src/view.rs`。
- 具体沿用：Coral 深浅主题 token；100 列断点与 28 列侧栏；`›` 选中标记；侧栏分区、页脚提示布局；圆角弹窗和三点标题装饰。
- 本项目改动：以 Node.js ANSI 单元格渲染器实现，将项目/会话换为班级/学科，将对话区换为学生表格，将审批弹窗换为评分确认与自定义输入。

本项目原型代码按 GPL-3.0-or-later 提供。Blora 原源码文件没有改动；参考目录中的其他 harness 实现没有用于本次移植。弹窗第一个圆点支持点击关闭，其余圆点为视觉装饰；操作支持鼠标和弹窗内标注的键盘快捷键。

## QRCode

终端二维码使用 `qrcode` 1.5.4（MIT，Copyright (c) 2012 Ryan Day）在本地编码。依赖许可随 npm 包安装于 `node_modules/qrcode/license`，依赖版本锁定于 `package-lock.json`。安装使用 `npm ci`。二维码 token 不发送到第三方编码服务。

## ExcelJS

历年学情使用 `exceljs` 4.4.0 在本地生成 XLSX。依赖许可（MIT）随 npm 包安装于 `node_modules/exceljs/LICENSE`。

## Fluent UI System Icons

网页端与验收台的界面图标来自 Microsoft Fluent UI System Icons：

- `@fluentui/react-icons` 2.0.347（MIT），用于 `web/` 的 React 图标组件。
- `@fluentui/svg-icons` 1.1.347（MIT），用于生成 `desktop/preview/index.html` 的内联静态 sprite。
- 项目地址：<https://github.com/microsoft/fluentui-system-icons>。
- 许可证：MIT，Copyright (c) Microsoft Corporation。
- 图标颜色统一由 `currentColor` / `primaryFill` 继承，未写死色值；尺寸使用 Fluent 的定尺寸资产，不做跨尺寸缩放。
