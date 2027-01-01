# Folio 配色定样

> **已归档（2026-12-24）。** 选定的「杏纸与常青」和字体已随第 16 批（#2031）进入产品，此后按[决定 60](../../../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-60)和 #3241 调整过，现行取值以 [`folio.json`](../../../../packages/design-system/resources/skins/folio.json) 与 [`folio-rounded.json`](../../../../packages/design-system/resources/fonts/folio-rounded.json) 为准，效果在[组件板](../../../../tooling/design-board/README.md)换到 Folio 皮肤看。本目录保留当时的比较记录。

状态：**一骏 2026-11-08 已选「杏纸与常青」grove 作为 Folio 正式配色**，另两套留作未选对照。第 16 批可操作视觉样；这次配色决定不代表 B/C 产品实现完成，生产资源裁法与增长仍待批准。沿用 2026-11-04 的方案 C「旁边一张样张，确认再用」与 2026-11-08 的 Resource Han Rounded v1.910 + Nunito；这里不重新决定字体或设置交互。需求来源：[字体、皮肤与语言系统](../../../../specs/font-and-skin-system/spec.md)、[B/C 开工前检查](../../../../specs/font-and-skin-system/bc-preflight.md)、[已有外观定样](../appearance-selection/README.md)。本目录不含产品实现。

## 配色决定

三套皮肤共用同一布局、字重、圆角和状态语义，只比较配色。

| 方向 | 桌面与主操作 | 阅读感受 |
| --- | --- | --- |
| **已选：杏纸与常青 / Apricot & evergreen** | 暖杏纸、深松绿、蓝绿焦点 | 温暖、松弛，偏纸张与植物 |
| 未选：鸢尾与水蓝 / Iris & water blue | 雾紫、靛蓝、水蓝焦点 | 清透、明快，偏数字工作空间 |
| 未选：陶白与浆果 / Porcelain & berry | 暖陶白、紫浆果、灰蓝焦点 | 柔和、亲近；错误另用偏橙的红色 |

保留 Soft Workbench 作基准。正文、按钮、错误、链接与状态的对比通过 `check-palette.mjs` 逐组计算；只证明这里列出的前景/背景组合，不代替产品全页无障碍验收。

## 复用与边界

- `build.mjs` 调用产品 `lookCardSection`、`lookProofSection`，原型从生成结果取现有卡片/样张节点，不手写第二套卡片。现有导出以板的一整节为单位，所以生成材料有未展示的标本；产品源码与导出未改。
- 样张内部保持 `inert`，只作为有名字的图；主按钮不带键位提示，代码折行。字体 loading 状态按需求禁用「用上」，纠正现有板标本 loading 可用的差异。
- 使用现有 `APPEARANCE_BOARD_STYLES`、`lookRules`、`renderSheet`、`renderRadioGroup` 与共用 `kit` 的真实按钮、图标、状态环。窄屏由原生 dialog 提供模态焦点行为，样张同一 DOM 节点移入/移出实际 `mw-sheet`。
- 配色在 `directions.mjs`，每份是 SDK `parseSkinFile` / `resolveSkin` 接受的皮肤数据；基线和未覆盖角色来自现行资源文件。字体方案同样经 `parseFontScheme` / `resolveFontScheme`；不手抄旧令牌表。生成规则同时覆盖 html/body。
- 淡入使用现有实件的 View Transition 样式；动态候选的绑定留在原型。与现有板运行逻辑相同，减少动态效果、后台页、`data-craft-still` 或没有 View Transition 时直接换。没有新增产品淡入组件，也未宣称已接好产品应用链。
- 顶部调试条、页面内固定内容、布局装配和候选绑定仅属于原型。内置卡的更多菜单不在本次皮肤选择样里展示，D 段制作能力仍归第 71 批。

## 定样字体

原型的临时字体与复现步骤见[原型存档](https://github.com/molis-ai/molis-work/tree/a45ddf09fc5b826d17470e7ace38be54c9bc9469/docs/design/archive/folio-baseline)。当前字体方案见[字体资源](../../../../packages/design-system/resources/fonts/)。

## 本机定样字节

| 字重 | 中文静态 TrueType WOFF2 | Nunito 拉丁静态 WOFF2 |
| --- | ---: | ---: |
| 400 | 1,478,460 B | 16,344 B |
| 500 | 1,487,640 B | 16,460 B |
| 600 | 1,492,944 B | 16,548 B |
| 700 | 1,500,656 B | 16,232 B |

八份合计 **6,025,284 B**。中文每份 7,951 glyphs、7,810 个 Unicode 映射；四个字重均有 TrueType `glyf`、没有 `fvar`，`usWeightClass` 分别为 400/500/600/700。这里只是本机定样全覆盖文件，**不是生产切片策略或资源增长许可**。字体、许可证副本与转换产物仍只在临时目录。

## 验证

`capture.mjs` 使用公共 `ChromeHarness` 与 `MOLIS_WORK_TEST_CHROME` / `~/.local/bin/molis-test-browser`；每次独立临时资料目录，结束关闭自己的浏览器并删除目录。截图和 `verification.json` 全部写在已忽略的 `.impeccable/qa/folio-baseline/`，不入库。

矩阵为 3 套 × 1440/1024/390 × 中英 × 深浅：每组合有正常设置页、用上后的工作台、真实 404 失败样张，并逐次恢复真实加载。额外检查真实请求暂停时禁用用上、编辑节点/文字/选区/焦点/滚动保留、键盘开/关窄屏样张、inert 内容与实际使用的字体。截图命名为 `<grove|iris|berry>-<width>-<zh|en>-<light|dark>-<settings|work|failed>.png`。

本轮结果（2026-11-08）：36 个组合、正常/失败共 72 状态、109 张采集图通过；每个组合另核对实际 `data-resolved-theme` 与纸面颜色，避免把控制器状态当成已渲染结果。导航等待新页面标识和准确 query，未沿用旧文档。加载时暂停了 8 个真实字体请求，恢复后实载；选区 3–11、焦点、滚动 360 和编辑节点均保留；底 sheet 的键盘闭环与真实 404 重试通过；CDP 实际字体记录包含 `Molis Preview Rounded` 和 Nunito。控制台未捕获未处理脚本异常。未跑本机 Full，未碰真实 Home。

这份验证只支持隔离原型的布局与所列交互，不证明 B/C 产品工程完成、真实 Home 多窗口同步或一骏本人验收。
