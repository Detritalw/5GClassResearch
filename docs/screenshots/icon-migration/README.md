# 图标迁移截图

迁移目标：`web/` React 端改用 `@fluentui/react-icons` 的定尺寸组件，`desktop/preview` 验收台改用 `@fluentui/svg-icons` 生成的静态 sprite。图标颜色统一走 `currentColor` / `primaryFill`，不再使用自绘图标路径。

## 改前 / 改后

| 页面 | 改前 | 改后 |
|---|---|---|
| 验收台登录页 | `before-preview-login.png` | `after-preview-login.png` |
| 验收台班级选择 | `before-preview-classroom.png` | `after-preview-classroom.png` |
| 验收台课堂页 | `before-preview-lesson.png` | `after-preview-lesson.png` |
| React 放映浮条组件 | — | `after-react-toolbar.png` |
| React 图标画廊（16/20/24/32 与 Filled） | — | `after-react-gallery.png` |

## 尺寸与变体口径

- 常规按钮/面板标题：20px。
- 工具栏、紧凑列表、状态栏：16px；Fluent 没有 16px 资产的图标（如 `wifi`、`qr_code`、`dual_screen`、`power`、`board_games`）使用其最小可用尺寸 20px，不做缩放。
- 卡片主图标：24px；大侧翻页：32px。
- 常态使用 `Regular`；仅选中、激活或 live 状态使用 `Filled`。
- 验收台 sprite 由 `npm run preview:icons` 从 `@fluentui/svg-icons@1.1.347` 重新生成。

## 语义决策

- 快速作答：`ClipboardTask`（视觉延续“便签+勾”），排名与分析拆为 `Trophy` 与 `DataBarVertical`。
- 清页：`Delete`（延续垃圾桶视觉）。
- 点名：`HandRight`（Fluent 无 `HandRaised`）。
- 掷骰子：`BoardGames`；随机场景：`ArrowShuffle`（Fluent 无 Dice）。
- 大屏放映浮条：20px；普通工具栏和紧凑列表：16px。