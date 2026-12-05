# Windows 大屏客户端 · 浏览器验收台（desktop/preview）

零依赖的纯前端验收台，用来在**没有 Windows / Office / 双屏 / 扫描仪**的机器上，先行演练
`docs/Windows 大屏客户端接手提示词.md` 里 P0 首版的交互、防重与隔离规则，并承载 P1 功能对照表
与 P0 构建发布检查。它是 `desktop/`（Electron）与 `web/`（React）真实实现的**模拟对照**，不是发布包。

> 所有业务写入都是本地模拟，不会向学校真实服务发起请求；DPAPI、PowerPoint/WPS、PowerShell 放映
> 监测、LibreOffice 转换、双屏定位、扫描仪均为模拟。真实账号、真实 Office 双屏、扫描仪与内网 HTTPS
> 部署仍须在授权环境单独验收，不能用本验收台的结果替代。

## 外观：遵守 BloraDesign3-ARCHIVE 的「晶液 Liquid」

本验收台与真实客户端（`web/` React + `desktop/` Electron 共用样式）统一采纳档案
`BloraDesign3-ARCHIVE/themes` 中的**晶液 Liquid** 设计（不再提供基础/档案/仪表切换）：

- **晶液 × 明暗 × 六配色**：`data-theme` = light / dark（缺省跟随系统）；
  `data-palette` = 青灰 mineral（默认）/ 冰蓝 ice / 暖砂 sand / 苔绿 sage / 雾紫 iris / 烟粉 rose。
  右侧控制台「外观 · 晶液 Liquid」可切换，快捷键 **D** 明暗 · **P** 配色，选择持久化到本机。
- **晶液五条规则**：① 内容优先——文字与数据坐在稳定纸面（sheet）上，玻璃只是浮在其上的控制层
  （标题栏 / 侧栏 / 浮条 / 菜单）；② 折射而非磨砂——Chromium 用逐元素 SVG 位移图做 backdrop-filter
  （`js/liquid.js`），其它引擎保留模糊兜底；③ 无描边无轮辉——边缘来自材质对比与柔和阴影；
  ④ 同心几何 28 → 20 → 12；⑤ 选中是一滴水——一颗玻璃胶囊在条目间滑动、拉伸（`FG.syncIndicators`
  把选中几何写进容器 `--ind-*`，`js/liquid.js` 负责行程拉伸、抬起与拖动落点）。
- **令牌迁移**：`css/blora.css` 从档案 `themes/core/base.css` 配色合同与 `skins/liquid/liquid.css`
  的 `:root` 令牌块迁移语义变量（表面三级、文字三级、1px 线、强调色、状态色、圆角、阴影、动效、
  玻璃材质、壁纸、图表分类色、投影课件色），`css/app.css` 只消费这些令牌。按档案 `INTEGRATION.md`
  的合同：只迁变量与规则，不复制产品 class。
- **壁纸**：产品「青灰」构图的内联 SVG（`js/liquid.js`），颜色由 `--wp-*` 表达，换配色只换颜色不换形状。
- **内容色**：Canvas 课件恒为纸面浅底（投影可读性），墨色/强调色随配色；图表用 `--chart-1..6`；二维码保持白底深码高对比。
- **焦点与动效**：焦点框只在键盘操作时贴合控件出现；遵守 `prefers-reduced-motion`。
- **来源追溯**（档案 git `78500fb`，sha256）：

| 源文件 | sha256 |
|---|---|
| `themes/core/base.css` | `ce8d355bcdbfcbcdc9667ddf24e73b54013b8a3f1fe45044f12a465449744468` |
| `themes/skins/liquid/liquid.css` | `e0a0213e5d4549782521348963df883d6eb4be6234ad3684be97886e5ae79e89` |
| `themes/skins/liquid/liquid.js` | 行为层（壁纸 / lens / 水滴）迁移参照 |

> 设计档案 `BloraDesign3-ARCHIVE` 不随本仓库分发；本仓库只保留迁移后的 `web/blora.css`、`web/liquid.ts` 与预览页。
> 真实客户端侧：`web/blora.css`（令牌）+ `web/app.css`（映射既有 class）+ `web/liquid.ts`（行为）+
> `web/appearance.tsx`（外观控件），登录页与工作台、放映浮条均已套用晶液；`web/server.js` 的 CSP
> `style-src` 增加 `'unsafe-inline'` 以支持动态 lens/壁纸内联样式（`script-src` 仍为 `'self'`）。

## 运行

纯静态文件，无构建步骤。建议用本地 HTTP 服务打开（`file://` 下部分浏览器限制 `localStorage`）：

```bash
cd desktop/preview
python3 -m http.server 8080
# 浏览器打开 http://localhost:8080/
```

任何静态服务器均可（`npx serve`、`caddy file-server` 等）。无需联网；图标是从 `@fluentui/svg-icons`（MIT）生成并内联到 `index.html` 的静态资源，运行时没有外部素材请求；音效由 WebAudio 合成。重新生成图标使用 `npm run preview:icons`。

## 三个工作台

- **大屏客户端**：登录（左本机账号 / 右默认扫码，可切密码、链接、业务会话）→ 开课 → 讲义下载放映 →
  课堂浮条互动。支持应用内 PDF/PPT 放映、Office 编辑/放映切换、双屏演讲者视图、全屏与键盘翻页。
- **功能对照表（P1）**：TUI ↔ 网页版逐项对照，含状态、接口依据、证据、差距与验收步骤；可就地修订、
  搜索/排序/筛选，导出 Markdown / JSON。口径：查询入口与原始 JSON 详情不计为完整业务流程。
- **构建与发布（P0）**：可复现构建步骤、当前阻塞、模拟构建输出与发布检查清单；区分「可模拟」与
  「真实硬件」，导出 `BUILD-WINDOWS.md`。

右侧**验收控制台**可切换分辨率（1080p/2K/4K/1366×768）、系统缩放（100–175%）、应用字号、对比度、
双屏与放映屏幕、浮条默认高度、网络、默认放映方式、Office/LibreOffice/监测可用性、写入门禁
（严格＝授权测试账号＋测试班 / 宽松＝仅演示）与故障注入；并记录「写入 · 确认 · 回读」日志、维护验收
清单、导出验收报告。结果未知的写入会锁定对应域，需在日志里人工核对「已生效 / 未生效」后解锁。

## 与接手提示词 P0 的对应

| P0 项 | 验收台演练点 |
|---|---|
| 2 登录两栏 / 竞态 / DPAPI / 自动开课 | 扫码刷新·取消·切换与选账号竞态只产生一个会话；保存账号模拟 DPAPI 保险库；登录直入开课区，自动开课优先恢复进行中课堂 |
| 3 讲义排序 / 原址与预览 / 下发独立 | 课堂列表缺 `update_time` 时按稳定 `object_id` 从教学列表补齐，未知排末尾；展示 ow365 `furl` 解析原址；下发与下载互不触发 |
| 4 下载进度 / 取消 / 重试 / 去重 / 清理 / 浮条 | 无 `content-length` 走不定进度；400MB 上限与签名校验；取消清理 `.part`；手动重试；重复点击拦截；切账号清理残留；编辑窗口不弹浮条，放映浮条跟随实际放映屏幕，退出即隐藏 |
| 5 应用内放映 / 缺转换器 / 断网 | PDF 直接放映，PPT 依赖 LibreOffice（缺转换器/转换失败有明确提示并说明动画媒体丢失）；断网可放映已下载课件；切账号不残留旧课件与学生数据 |
| 6 大屏可读性 / 首屏互动 | 分辨率·缩放·字号·对比度可调；浮条首屏点名/抢答/快速作答/拍照作答/加减分，更多含名册/排名/教具/助手/分析/下课；快速作答学生明细与拍照批改可完成 |

## 无头冒烟回归（可选 jsdom）

`smoke.test.js` 用 jsdom 加载本验收台并驱动关键流程，验证交互与防重/隔离逻辑。jsdom 是**可选开发
工具，不进入仓库依赖**；未安装时整体 skip，不影响 `npm test`（后者只跑 `tests/*.test.js`）。

```bash
npm install --no-save jsdom          # 或在独立目录安装后：export NODE_PATH=/path/to/node_modules
node --test desktop/preview/smoke.test.js
```

覆盖的回归点：

- 启动无脚本错误、进入登录页。
- **模态清空回归**：保存大屏设置、切换账号在 `await modal(...)` 之后仍能读取弹窗内控件
  （`#pCls`/`#pSub`/`#accSel`），不再因弹窗提前清空而崩溃。
- **GET 写入超时注入**：确认框内取消勾选则不注入、勾选则进入结果未知锁并锁定该域，人工核对后解锁。
- **结果未知锁按账号隔离**：切换账号不串锁、不清空未核对的锁，切回原账号仍锁定。
- **拍照批改二次确认**：批改写入前必须确认，确认前不落库。
- **开课幂等**：已下课课堂不被自动开课复活；进行中课堂重启/重新登录恢复同一 `lesson_id`，不递增序号。
- **账号切换清除旧互动状态**：切账号后进行中互动/工具面板清空。
- P1 对照表与 P0 构建视图可渲染。

## 边界与后续

- 本验收台只证明交互与规则在模拟下成立；`desktop/` 的 Electron 打包、DPAPI 落盘、Office 双屏浮条定位、
  扫描仪与内网 HTTPS 仍属真实硬件验收，见接手提示词 P0.1 与构建发布工作台。
- 对照表状态反映真实 `web/`/`desktop/` 实现进度，不因本验收台模拟通过而上调。
- 2026-12-05：真实客户端（`web/`）的放映浮条已改为透明覆盖窗 + 纯图标 dock + 教师气泡，并新增应用内与 Office 放映的批注；批注通过 `draw/save` 静默自动合并保存到课堂。本验收台仍保留图标 + 文字和模拟面板，便于可读性对照；真实样式、批注和焦点行为以 `web/`、`desktop/` 及 Windows 真机验收为准。
