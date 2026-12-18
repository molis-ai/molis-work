# 插件创作工作台

`@molis-ai/molis-work-plugin-studio` 是 Molis Work 的内置插件创作台，采用 **特化 Coding Agent ＋ 透明可调 Advanced Settings ＋ Isolated Test Sandbox** 三支柱架构：创作助理在个人分区的工作区里直接编写与官方插件完全同构的标准插件源码（`manifest.json`、`index.mjs`、可选 `client.mjs`、`locales/*.json`、`prompts/*.md`、`skills/*/SKILL.md`），遵循用户可自由开关和改写的 Advanced Settings 软指引，通过与生产同合同但物理隔离的 Isolated Test Sandbox 获取实时预览与报错反馈，并随时支持一键打包与安装（提醒永不阻断安装）。

## 核心架构组成

- **宿主界面申报与舞台外壳**：`src/surface.ts`（`studioSurface`）、`src/manifest.ts`、`src/workbench.ts`、`src/agent-studio-view.ts`、`src/agent-studio-styles.ts` 与 `src/client.ts`（`src/browser/` 经 esbuild 打成 `dist/studio-client.js`）。工作台将其挂载于标准 `srcdoc` 帧，经 `host.invokeAction` 调用 `system.plugin-studio` 动作，提供草稿列表、构建、沙箱预览、沙箱重置与一键安装（调 `plugin_builder.package` 交外壳安装单 `host.packageInstall`）。
- **草稿存储（`src/drafts.ts`）**：草稿归本人、不属于项目，`plugin_uuid` 建稿即定（无插件版本号）。元数据落盘 `home/home.db` 的 `plugin_studio_drafts` 表（`PLUGIN_STUDIO_HOME_TABLES`），经 `@molis-ai/molis-work-storage` 的 `withHomeDatabase` 读写。源码位于个人分区主人文件目录 `<Home>/projects/personal/plugin-files/plugin-studio/drafts/<build_uuid>/`，构建产物位于旁侧 `builds/<build_uuid>/`；草稿 ID 严格校验为 UUID 且拒绝符号链接逃逸（`C-03`，[S-studio-build-contained](../../docs/system/security-invariants/S-studio-build-contained.md)），删稿连同源码与构建一并清理。
- **公开动作（`src/actions.ts`，提供方 `system.plugin-studio`，作用域 `home`）**：
  - 草稿管理：`plugin_builder.drafts.create`、`plugin_builder.drafts.list`、`plugin_builder.drafts.get`、`plugin_builder.drafts.delete`（删除仅本人）；
  - 构建与打包：`plugin_builder.build`（`scheduling: "concurrent"`，响应 `signal` 与 `beforeEffect`，取消或撤权不换入产物）、`plugin_builder.package`（从最近构建中选取入口和清单声明的资源，打成标准 `PluginPackageBundle`，`plugin_uuid` 固定为草稿 UUID，构建带警告或错误也允许打包并以 `build_ok` 标明，未构建或缺 `manifest.json`/`index.mjs` 时报 `plugin_builder.package_unbuilt`）；
  - 高级设置：`plugin_builder.settings.get`、`plugin_builder.settings.save`、`plugin_builder.settings.reset`（写操作仅本人，`C-05`）；
  - 创作会话：`plugin_builder.session.send`、`plugin_builder.session.get`、`plugin_builder.session.control`；
  - 隔离沙箱：`plugin_builder.sandbox.test`、`plugin_builder.sandbox.invoke`、`plugin_builder.sandbox.preview`、`plugin_builder.sandbox.reset`。
- **支柱一 · 特化 Coding Agent（`src/agent.ts`）**：复用 Home 唯一的 Prologue Agent Loop 与文件工具。本包声明 `PLUGIN_STUDIO_AGENT`（角色 `plugin-builder`，`workspace-write`，不含 `run-command`，检查统一走沙箱动作）及只读评审子角色 `plugin-reviewer`；英文单份提示词位于 `prompts/`，开发标准段为 `protected` 并按当前 Advanced Settings 每轮实时渲染注入。宿主在 `apps/local-host/src/plugin-studio-agent.ts` 装配运行时，唯一授权目录为当前草稿文件夹，且每份草稿拥有独立对话（`plugin_studio_sessions` 表），删稿同时停止轮次并归档对话。
- **支柱二 · 透明软 Advanced Settings（`src/settings.ts`）**：`PluginStudioAdvancedSettings` 承接代码与数据、界面与体验、语言与文案、沙箱自测、平台协作（`platformIntegration`）、自定义规则与 Agent 偏好等全部软标准，支持按角色覆盖（`roles[<role_id>]`），经 `renderStudioStandardsPrompt(settings, role)` 序列化注入系统提示词。存储于 `home/home.db` 的 `plugin_studio_settings` 表，未知扩展字段宽容保留；所有标准均为纯软指引，宿主零硬拒。
- **支柱三 · Isolated Test Sandbox（`src/sandbox.ts`）**：按与正式安装代码包完全同构的执行路径运行草稿构建（`codePackageDefinition`、Home 唯一的 `ExtensionHost` 独立 worker、标准分区库客户端），代码复制至 `plugin-packages/.studio-sandbox/<build_uuid>/`，数据落于系统临时目录新建的隔离分区（`.../<build_uuid>/libraries/<plugin_uuid>.db`），权限仅存内存且不接入真实连接、密钥、模型、同步或业务分区（守 `C-02`、`C-11`）。`plugin_builder.sandbox.preview` 提供受 `Origin: null` + `sec-fetch-dest: script` + HMAC 保护的实时 `srcdoc` 预览（`C-01`/`C-10`），预览动作调用仅入沙箱实例；重置、删稿或宿主关闭立即清理并令旧预览地址 404（`C-09`）。宿主实现位于 `apps/local-host/src/plugin-studio-sandbox.ts` 与 `apps/local-host/src/plugin-studio-sandbox-http.ts`。
  - 预览和已安装页面都用 `client.mjs` 默认导出的函数挂载页面。预览等函数执行成功后才报告 `mounted`。模块加载成功但没有这个入口时，预览只报告 `loaded`，不会调用具名导出的 `mount` 或默认导出对象上的 `mount` 方法。
- **纯构建管道（`src/build.ts`）**：`buildDraft({ root, out })` 以不跟随链接方式先将草稿拷入独占临时目录，经 `esbuild` 打包 `src/index.ts`（node24）与可选 `src/client.ts`（es2022），复制 `manifest.json`、`locales/*.json` 等包文件，输出非阻断 `manifestAdvisories` 刷新与结构提醒至 `warnings`（见 [Refresh rules](../../skills/molis-plugin-dev/elements.md#core-design-rules)），并原子换入 `out`。构建期绝不执行草稿代码或 npm 脚本（`C-10`，[S-studio-sandbox-contained](../../docs/system/security-invariants/S-studio-sandbox-contained.md)）。

## 开发要求

- 负责：插件创作台的宿主界面申报、舞台外壳、个人草稿存储、特化 Coding Agent 声明、透明软 Advanced Settings、纯构建管道与隔离测试沙箱合同。它是平台能力，不是插件（不在插件目录、设置、市场与项目成员里，路由与内部编号沿用 `plugin-builder`）。
- 不负责：模型凭据、运行时所有权、任意代码执行。生成代码只在 `ExtensionHost` 与 `srcdoc` iframe 中执行（`C-10`），绝不在宿主进程执行。
- 公开入口：`@molis-ai/molis-work-plugin-studio`（`src/index.ts`，经 `dist` 导出）与 `@molis-ai/molis-work-plugin-studio/surface`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`（`home.db` 唯一入口）；第三方依赖含 `esbuild`（仅打包，不执行草稿代码）。Agent Host 与 ExtensionHost 不由本包直接导入，由宿主经 `PluginStudioPorts` 注入；不导入其他插件、App、Horizontal Service 或 Module 实现（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 代码隔离与无宿主机执行（`C-03` / `C-10`）：草稿源码与构建不跟随符号链接且不逸出草稿目录；构建期零代码执行，生成插件仅在 `ExtensionHost` 与 `srcdoc` iframe 运行，本包不持有模型凭据。
  - 沙箱物理隔离与即时失效（`C-01` / `C-02` / `C-09` / `C-11`）：测试沙箱使用独立临时分区库与内存权限，绝不触碰真实业务分区、密钥或连接；重置、删稿与取消立即释放实例并令旧预览地址失效。
  - 软指引零宿主硬拒：Advanced Settings 保存与恢复仅限本人（`C-05`），所有质量、样式、测试标准与 `manifestAdvisories` 提醒仅作反馈，从不阻断保存、构建、试装或安装。
- 界面文字：`plugin-builder.*` 稳定键位于 [中文](locales/zh.json)、[英文](locales/en.json)、[日文](locales/ja.json) 三语词包。
- 运行前构建：`pnpm --filter @molis-ai/molis-work-plugin-studio run build`；改共享依赖先在仓库根目录运行 `pnpm build`。
- 改动后必跑：`node scripts/run-tests.mjs tests/plugin-registry-generation.test.ts tests/ui-text-locale-files.test.ts tests/plugin-studio-build.test.ts tests/plugin-studio-settings.test.ts tests/plugin-studio-agent.test.ts tests/plugin-studio-sandbox.test.ts tests/security-invariants-plugin-studio-build.test.ts tests/security-invariants-plugin-studio-sandbox.test.ts`
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../skills/molis-plugin-dev/SKILL.md)、[docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
