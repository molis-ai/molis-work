# 插件创作工作台

状态：第 113 批 `113-5` ⑤ 改造中。旧的「10 阶段 JSON-DSL 设计审讯机」（设计者 / 体验 / 界面 / 复查 / 实现 / 修复 / 验收各阶段、Jev 选零件、能力目录截断、Seatbelt 构建门 G1–G6、无头 Chrome 验收、签名发布、创作私有 KV 同步与 `pnpm studio:replay` 回放棘轮）已整体删除；新创作台是一个**特化 Coding Agent**：在个人层的工作区里写与内置插件同构的标准插件源码，按 Advanced Settings 的软指引工作，由 Isolated Test Sandbox 给反馈，用户随时可以安装（[总规范 §5.5](../../specs/slimming-and-unified-permissions/spec.md)、[113 批「K 线前瞻要求」](../../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-studio-forward)）。

本包现在有五样：
- **宿主界面申报与舞台外壳**：`src/surface.ts` 的 `studioSurface`、`src/manifest.ts`、`src/workbench.ts` 与 `src/agent-studio-view.ts`（舞台，暂时只显示「正在重做」）。`src/agent-studio-styles.ts` 只剩舞台占位的三条规则（铺满舞台、底色、一行居中说明，全用工作台的语义变量）；旧样式表与类名前缀随旧创作台删除，新页面在 K2-c 随自己的客户端带样式表。
- **草稿**（`src/drafts.ts`）：草稿属于本人、不属于项目；`plugin_uuid` 建稿即定。行只在 `home.db` 的 `plugin_studio_drafts` 表里（`PLUGIN_STUDIO_HOME_TABLES`，主人是本包），只经 `@molis-ai/molis-work-storage` 的 `withHomeDatabase` 读写，宿主在 `apps/local-host/src/home-stores.ts` 的 `HOME_DATABASE_TABLES` 里登记。源码在个人分区里本包的主人文件下：`<个人分区根>/plugin-files/plugin-studio/drafts/<build_uuid>/`，构建产物在旁边的 `builds/<build_uuid>/`；路径只经 storage 的 `ensurePlatformOwnerFilesBase` 拼（平台包的主人名形如安装 ID 即拒），个人分区根由宿主解析后传入（`ownerFilesRoot(home, "personal")`），草稿 ID 先核对是 UUID 再进路径，`drafts/`、`builds/` 是链接即拒（`C-03`，同属 S-studio-build-contained）。删稿连同源码与构建一起删。
- **动作**（`src/actions.ts`）：`plugin_builder.drafts.{create,list,get,delete}@1`（`delete` 在效果声明落地前只给本人）与 `plugin_builder.build@1`（`scheduling: "concurrent"`，把调用的 `signal` 与 `beforeEffect` 交给构建，取消或撤权后不换入产物），提供者 `system.plugin-studio`，作用域 `home`；页面、助理、工作流与 MCP 共用这一份，宿主在 `apps/local-host/src/project-host.ts` 的平台提供者名单里登记一次。
- **Advanced Settings**（`src/settings.ts`，支柱二）：`PluginStudioAdvancedSettings` 是创作助理遵循的开发标准（代码与数据、界面与体验、语言与文案、沙箱自测、平台协作 `platformIntegration`、本人自己的规则、Agent 偏好）。每条都可开关、换档位或用本人的话改写，并可按角色分设（`roles[<role_id>]` 只改它写到的）；`renderStudioStandardsPrompt(settings, role)` 把它们写成一段 Markdown 注入创作助理的系统提示词。只是软指引：宿主从不因哪条没满足而拒存、拒构建、拒试装或拒安装。存在 `home.db` 本包的 `plugin_studio_settings` 表（同在 `PLUGIN_STUDIO_HOME_TABLES`），经 `plugin_builder.settings.{get,save,reset}@1` 读写，`get` 同时给出生效后的标准和注入的提示词原文；保存什么形状都收，不认识的标准或档位原样保留、按默认生效。
- **构建**（`src/build.ts`）：`buildDraft({ root, out })` 纯函数，用 esbuild 打 `src/index.ts`（node24）与可选的 `src/client.ts`（es2022），复制 `manifest.json` 与 `locales/*.json`。只守 `C-03`（[S-studio-build-contained](../../docs/system/security-invariants/S-studio-build-contained.md)：先把草稿以不跟随链接的方式拷进宿主独占的临时目录，检查与打包都在拷贝上；指向草稿外的链接、硬链接、管道、套接字与设备文件拒绝；草稿的 `tsconfig.json` 不读；import 只能解析到拷贝或两个平台包；输出目录不能和草稿互相包含）。每次构建在 `out` 旁的临时目录里做完再整体换入 `out`，`out` 里只有这一次的产物和描述它的 `build-result.json`（失败时没有可装的旧文件）；`signal` 取消或撤权后不换入。构建消息带稳定的 `code`，调用方按 `code` 分支、不看文案，消息里不带绝对路径。`C-10` 靠「从不执行」守住：不调 npm、安装包里不带 `package.json`，草稿声明的 `scripts` 只作为提示列出。

还没做的（113 批 K 线定稿）：创作台 Agent 走 agent-host 标准起跑，本人建稿时在目录库登记草稿目录并 `setDirectoryAccess` 为可读写（K2-b），要等 P 线把运行目录改为「分区登记过的目录 + 统一权限服务」；页面与刷新走 `invalidate(target)` 单条 SSE（K2-c），要等 C 线合同与 X 线宿主。

The build reads the authored manifest and emitted code in its private output directory for refresh advisories. They appear in `warnings` with a code, location and platform text reference. The build action can resolve the reference in the caller’s language. The saved report keeps the reference for the next reader. [Refresh rules](../../skills/molis-plugin-dev/elements.md#1-refresh-and-invalidation)

## 开发要求

- 负责：插件创作台的宿主界面申报与舞台。它是平台能力，不是插件（第 47 批 47-1 C，用户 2026-11-22）：不在插件目录、设置、市场与项目成员里；地址与编号仍是 `plugin-builder`。
- 不负责：模型凭据、运行时所有权、任意代码执行。生成的代码只在扩展进程与 `srcdoc` iframe 里执行（`C-10`），绝不在宿主进程里执行。
- 不变量：
  - 生成的插件代码只在扩展进程与 `srcdoc` iframe 里执行，从不进宿主进程（`C-10`）；本包不持有模型凭据。
- 公开入口：`@molis-ai/molis-work-plugin-studio`（`src/index.ts`，经 `dist` 导出）与 `@molis-ai/molis-work-plugin-studio/surface`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`（`home.db` 唯一入口）、`esbuild`（只用来打包草稿，不执行草稿里的任何东西）。不导入另一个插件、App、Horizontal Service 或 Module 的实现（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 界面文字：`plugin-builder.*` 键在自己的 [中文](locales/zh.json)、[英文](locales/en.json)、[日文](locales/ja.json) 词包里。
- 运行前构建：`pnpm --filter @molis-ai/molis-work-plugin-studio run build`；改过共享依赖先在仓库根目录 `pnpm build`。
- 改动后必跑：`node scripts/run-tests.mjs tests/plugin-registry-generation.test.ts tests/ui-text-locale-files.test.ts tests/plugin-studio-build.test.ts tests/plugin-studio-settings.test.ts tests/security-invariants-plugin-studio-build.test.ts`。
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../skills/molis-plugin-dev/SKILL.md)、[docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
