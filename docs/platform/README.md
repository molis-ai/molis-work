# Platform

> **决定 70（2026-11-28）口径切换声明**：平台基座的现行演进边界以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准（零运行期签名/插件版本、唯一 `plugin_uuid` + 独立分区库 + 单扩展进程 + 懒加载 `srcdoc` iframe、`S01..S22` Opt-In Manifest、`UnifiedPermissionService` 与 Coding Agent 创作台；旧 `studio:replay` 与签名描述将于 `113-2`～`113-8` 随代码同步删改）。

Molis Work 是本地优先的插件基座加多个插件。Platform 就是这个基座：一个 Home 的宿主、统一动作目录与授权、Plugin Runtime、工作台外壳和共享的 Prologue AI 运行时。它提供所有 Module、Service、Plugin 和 App 共用的机制，但不拥有 Goal、Artifact、Feed、Action、Session 等业务事实——内容和事实属于各插件，每项事实只有一个 owner（见 [SSOT](../SSOT-MATRIX.md)）。

- [Plugin Platform](PLUGIN-PLATFORM.md)：Kernel、Plugin Runtime、SDK、签名、授权和 Provider Binding。
- [Plugin 开发](PLUGIN-DEVELOPMENT.md)：完整写插件见官方 Skill [`skills/molis-plugin-dev/`](../../skills/molis-plugin-dev/SKILL.md)（含 Host 装配、CLI、接入）；本手册管本地源码运行、MCP 贡献、动作录取、打包签名。改平台合同时两处一起更新。
- [Prologue AI 开发手册](PROLOGUE-AI.md)：单次有界模型调用、Agent 轮次、提示词治理、上下文设计与评测诊断的唯一 AI 手册。
- [Local Host 与 Host Client](LOCAL-HOST.md)：本机常驻宿主进程边界、串行队列、并发声明、多语言错误出口与源码分区。
- [项目设置与目录归属](PROJECT-SETTINGS.md)：项目输入/输出目录、Agent 运行时选择与插件私有偏好的归属边界。
- [公开状态词表与状态环家族](STATE-VOCABULARY.md)：平台 29 个公开状态、21 个状态环家族与七义映射。
- [Storage and Exchange](STORAGE-AND-EXCHANGE.md)：本地存储、可靠交换、同步分工和 Server 边界。
- [UI Platform](UI-PLATFORM.md)：Workbench、UI Host、Design System、Slot 与嵌入。
- [Desktop App 与 Tauri](DESKTOP.md)：macOS 外壳、面板、菜单栏、Native Adapter 与发布边界。
- [Contracts and Operations](CONTRACTS-AND-OPERATIONS.md)：Contracts、Observability、Test Kit 与边界门禁。
- [Molis Work 会联网去哪里](NETWORK.md)（[English](NETWORK.en.md)）：Molis Work 自己发起的出站网络逐类登记：去哪里、发出去什么、有什么限制；新增出站请求先改这一页，设置页的「服务连接」里放着链接。
- [创作台 Skill 回放与冒烟](STUDIO-SKILL-REPLAY.md)：改创作台挂载的 Skill、提示词或设计校验后怎样验证（`pnpm studio:replay`）。

Foundation package 的完整逐包 Contract 见架构 Spec 第 19 节；当前 package 清单与状态见 [`docs/SSOT-MATRIX.md`](../SSOT-MATRIX.md)。
