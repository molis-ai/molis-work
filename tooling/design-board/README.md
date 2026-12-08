# 设计系统组件板（开发态）

承载开发期组件展板（`/__ui/catalog`，`BLIND-27`）的共享标本章节、示例区块与展板示范脚本。本包仅列为开发依赖（`devDependencies`），不进入产品运行时依赖树、桌面安装包载荷、Home 发行版或 npm 归档。

包名：`@molis-ai/molis-work-design-board`。工作区开发工具包，只在 `MOLIS_WORK_DEVELOPER_MODE=1` 下由宿主（`apps/local-host/src/web-catalog-board.ts`）与工作台展板半边（`apps/workbench/src/board/`）按需加载。

## 本地开发

```bash
pnpm --filter @molis-ai/molis-work-design-board build
pnpm --filter @molis-ai/molis-work-design-board typecheck
node scripts/run-tests.mjs tests/design-system-giants.test.ts tests/primitives.test.ts tests/design-language.test.ts
```

## 开发要求

- 负责：开发期组件板（`/__ui/catalog`）的通用原语标本章节、示例区块、设计语言/对比度展板与展板浏览器演示脚本（`src/browser/catalog.ts`）。
- 不负责：生产界面组件与样式（归 `packages/design-system` 与 `packages/plugin-sdk`）、产品路由或桌面打包载荷。
- 公开入口：`@molis-ai/molis-work-design-board`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/ui`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-design-system`、`@molis-ai/molis-work-module-shelf`、`@molis-ai/molis-work-plugin-coding`、`@molis-ai/molis-work-plugin-diff`、`@molis-ai/molis-work-plugin-sdk`。方向：开发工具包只消费合同、设计系统、SDK 及仅用于开发期展板标本的公开 `./board-specimens` 入口，不反向进入任何生产包的 `dependencies`（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 本包绝不加入根包、`apps/workbench` 或 `apps/local-host` 的 `dependencies`，从而从桌面载荷、Home 安装包与 npm 发行归档中彻底剥离（`BLIND-27`）。
  - 标本复用 `packages/design-system` 与 `packages/plugin-sdk` 的真实生产原语、样式与浏览器辅助函数（`@molis-ai/molis-work-design-system/browser`），不在展板里维护第二套生产样式或颜色值（FSS-67）。
  - 展板浏览器演示脚本由 `src/browser/catalog.ts` 编译为 `dist/catalog-client.js` 并由 `src/board-clients.ts` 读取。
- 改动后必跑：`node scripts/run-tests.mjs tests/design-system-giants.test.ts tests/primitives.test.ts tests/design-language.test.ts tests/appearance-parts.test.ts tests/work-records-board.test.ts tests/capability-pack-board.test.ts`
- 相关手册：[DESIGN.md](../../DESIGN.md)、[skills/molis-design-ui/catalog-and-prototypes.md](../../skills/molis-design-ui/catalog-and-prototypes.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
