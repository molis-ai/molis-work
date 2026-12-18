# 设计系统组件板（开发态）

承载开发期组件展板（`/__ui/catalog`，`BLIND-27`）的共享标本章节、示例区块与展板示范脚本。本包仅列为开发依赖（`devDependencies`），不进入产品运行时依赖树、桌面安装包载荷、Home 发行版或 npm 归档。

包名：`@molis-ai/molis-work-design-board`。工作区开发工具包，只在 `MOLIS_WORK_DEVELOPER_MODE=1` 下由宿主（`apps/local-host/src/web-catalog-board.ts`）与工作台展板半边（`apps/workbench/src/board/`）按需加载。

通用界面、组件与交互要求见[设计指南](../../docs/design/DESIGN.md)。标本可以验证共享部件，组合示例可以尝试新的排法。正式页面的行为要从产品入口单独验证。

## 本地开发

在开发模式下打开 `/__ui/catalog` 即可操作示例。总览里的待办、附件和发送都只在当前页面演示，重置即可还原。按 `⌘ K`、`Ctrl K` 或 `/` 搜索全部章节。标注在总览显示实测尺寸，在章节中显示用法与可复制的类名。

每章按用途分组。点示例名可选择状态，也可用左右箭头逐个看。右上角「全部展开」恢复这一章的连续标本，`?chapter=all` 打开全目录。旧的 `#锚点` 和 `?section=锚点` 仍能定位。目录、标注和尺寸对照保留开发信息。

- 上手引导（`?chapter=patterns#arrival`）可选择材料、预览简报和重置。版本审阅（`?chapter=patterns#compare-adopt-bar`）可采用或放弃样稿，再撤销决定。
- 外观设置（`?chapter=composition#composition-settings`）可试字体、间距和强调色。按钮（`?chapter=controls#button`）可调尺寸、圆角和强调色。调节只影响旁边的示例。展开可查看原有标本及对照。
- 颜色板（`?chapter=language#palette`）按用途、色系和内容标记选色。选择 HEX 或 CSS 后点击色块可更新预览并复制当前值或变量引用。右上角的外观菜单可切换明暗，并在极净原生和当前工作台间对照。预览皮肤只在当前标签页记住，不写入工作台外观设置。
- 工作台骨架（`?chapter=workspace`）是决定 101 和 91-2T 的工作台部件，和产品用的是同一份样式与实现：可以开目录、分屏、在右边开几块，点任务看它的过程；「底栏与浮层」一节是产品整条底栏，圆里的面板按产品的方式打开。
- 事项线（`?chapter=workspace#work-line`）使用工作台部件和开发页专用的预览样式。可以选中事件、切换卡叠、尝试确认与撤销、移除与恢复附件，或从底栏计数进入对话清单。「标注」显示说明，「全部展开」可对照各状态。每个示例独立，不连接实际任务。

```bash
pnpm --filter @molis-ai/molis-work-design-board build
pnpm --filter @molis-ai/molis-work-design-board typecheck
node scripts/run-tests.mjs tests/design-system-giants.test.ts tests/primitives.test.ts tests/design-language.test.ts
node scripts/run-tests.mjs tests/catalog-studio.e2e.test.ts tests/catalog-gallery.e2e.test.ts
```

## 开发要求

- 负责：开发期组件板（`/__ui/catalog`）的通用原语标本章节、示例区块、设计语言/对比度展板与展板浏览器演示脚本（`src/browser/catalog.ts`）。
- 不负责：生产界面组件与样式（归 `packages/design-system` 与 `packages/plugin-sdk`）、产品路由或桌面打包载荷。
- 公开入口：`@molis-ai/molis-work-design-board`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/ui`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-design-system`、`@molis-ai/molis-work-module-shelf`、`@molis-ai/molis-work-plugin-coding`、`@molis-ai/molis-work-plugin-diff`、`@molis-ai/molis-work-plugin-sdk`。方向：开发工具包只消费合同、设计系统、SDK 及仅用于开发期展板标本的公开 `./board-specimens` 入口，不反向进入任何生产包的 `dependencies`（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 本包绝不加入根包、`apps/workbench` 或 `apps/local-host` 的 `dependencies`，从而从桌面载荷、Home 安装包与 npm 发行归档中彻底剥离（`BLIND-27`）。
  - 标本复用 `packages/design-system` 与 `packages/plugin-sdk` 的真实生产原语、样式与浏览器辅助函数（`@molis-ai/molis-work-design-system/browser`），不在展板里维护第二套生产样式或颜色值（FSS-67）。
  - 插件行视图由 [浏览器脚本](src/browser/plugin-rows.ts) 调用固定样例的绘制函数。宿主只按[组件板声明](src/plugin-specimens.ts)提供标识、名称、样式和词包。打开其他章节不会在宿主加载样例模块。
  - 展板浏览器演示脚本由 `src/browser/catalog.ts` 编译为 `dist/catalog-client.js` 并由 `src/board-clients.ts` 读取。
- 改动后必跑：`node scripts/run-tests.mjs tests/design-system-giants.test.ts tests/primitives.test.ts tests/design-language.test.ts tests/appearance-parts.test.ts tests/work-records-board.test.ts tests/capability-pack-board.test.ts`
- 相关手册：[通用开发要求](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
