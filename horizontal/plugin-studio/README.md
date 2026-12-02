# 插件创作工作台

状态：第 113 批 `113-5` ⑤ 改造中。旧的「10 阶段 JSON-DSL 设计审讯机」（设计者 / 体验 / 界面 / 复查 / 实现 / 修复 / 验收各阶段、Jev 选零件、能力目录截断、Seatbelt 构建门 G1–G6、无头 Chrome 验收、签名发布、创作私有 KV 同步与 `pnpm studio:replay` 回放棘轮）已整体删除；新创作台是一个**特化 Coding Agent**：在个人层的工作区里写与内置插件同构的标准插件源码，按 Advanced Settings 的软指引工作，由 Isolated Test Sandbox 给反馈，用户随时可以安装（[总规范 §5.5](../../specs/slimming-and-unified-permissions/spec.md)、[113 批「K 线前瞻要求」](../../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-studio-forward)）。

本包现在只剩宿主界面的申报与舞台外壳：`src/surface.ts` 的 `studioSurface`（宿主与外壳读的「宿主界面」名单申报）、`src/manifest.ts`、`src/workbench.ts` 与 `src/agent-studio-view.ts`（舞台，暂时只显示「正在重做」）。`src/agent-studio-styles.ts` 原样保留：其中 7 个动效（`as-arrive`、`as-click`、`as-pop`、`as-rise`、`as-shimmer`、`as-wired`、`as-wiring`）是要沿用到新界面的资产，新内核接上界面时再按新结构收拢样式。

## 开发要求

- 负责：插件创作台的宿主界面申报与舞台。它是平台能力，不是插件（第 47 批 47-1 C，用户 2026-11-22）：不在插件目录、设置、市场与项目成员里；地址与编号仍是 `plugin-builder`。
- 不负责：模型凭据、运行时所有权、任意代码执行。生成的代码只在扩展进程与 `srcdoc` iframe 里执行（`C-10`），绝不在宿主进程里执行。
- 不变量：
  - 生成的插件代码只在扩展进程与 `srcdoc` iframe 里执行，从不进宿主进程（`C-10`）；本包不持有模型凭据。
- 公开入口：`@molis-ai/molis-work-plugin-studio`（`src/index.ts`，经 `dist` 导出）与 `@molis-ai/molis-work-plugin-studio/surface`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`。不导入另一个插件、App、Horizontal Service 或 Module 的实现（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 界面文字：`plugin-builder.*` 键在自己的 [中文](locales/zh.json)、[英文](locales/en.json)、[日文](locales/ja.json) 词包里。
- 运行前构建：`pnpm --filter @molis-ai/molis-work-plugin-studio run build`；改过共享依赖先在仓库根目录 `pnpm build`。
- 改动后必跑：`node scripts/run-tests.mjs tests/plugin-registry-generation.test.ts tests/ui-text-locale-files.test.ts`。
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../skills/molis-plugin-dev/SKILL.md)、[docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
