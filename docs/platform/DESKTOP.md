# Desktop App 与 Tauri 边界

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：彻底根治 `?desktop=1` URL 穿透（改 Tauri `initialization_script`），Desktop 壳补齐落盘轮转日志替代 `Stdio::null()`、企业代理/CA 与 `scutil --proxy` 继承、WebView 缩放与窗口记忆、按 `MOLIS_WORK_HOME` 单实例锁、`mailto:` 放行、Dock/全屏修复、原生文件选择器、去除遗留升级等待态及 3→1 HTTP 栈（`BLIND-01`～`08`），`drop_wheel.rs` 改由通用 `capture.drop_targets` 驱动（`C10`），严格保留桌面端二进制全屏更新确认页本体（`D-40` B）。
> 本文中涉及 `?desktop=1` 上下文透传与旧拖放/启动约定的描述仅为过渡期现役记录，将于 `113-6`～`113-8` 随代码同步更新。

状态：AP4/DV4/Cutover 已迁入并完成本地 App/DMG 安装和真实窗口验收；本轮未做公开发布或公证
公开 package：`@molis-ai/molis-work-app-desktop`

## 1. 大白话说明

Desktop 是 Molis Work 在 macOS 上的“外壳和控制台”。它负责开窗口、启动本地服务、在菜单栏放一个「打开／恢复外观／打开日志目录／退出」的图标，并在本地服务暂时不可用时恢复连接。它不判断 Goal 是否完成、不保存 Project 正式事实，也不复制 Feed、Session 或其他 Module 的业务规则。

例如，用户从一个声明了 `work_terminals` 的插件对象（如 Goal 或第三方插件对象）打开 Codex 终端时（第 44 批 PEQ-17）：

1. 工作台的终端客户端请平台对象工作终端路由 `/projects/:projectId/api/work-terminals/:pluginId/:kind/:id` 开终端；平台（`system.work-terminal`）校验插件声明与调用者授权后，调平台的启动终端服务（S-103）。
2. 平台按配方生成命令与环境变量，在项目关联的工作目录里起进程，记下终端（`plugin_terminal_panels`）并把它的 work context 绑到项目；权限撤销、插件停用/卸载或对象删除时平台立即终止存活进程。
3. 终端客户端经受保护的 `/pty` WebSocket 只附着、输入、改尺寸；这个通道不起进程。Desktop 不参与这条线，Tauri Adapter 控制窗口和原生入口。

## 2. 代码各管什么

| 路径 | 职责 | 不负责 |
| --- | --- | --- |
| `apps/desktop/src/shell.ts` | 识别原生 Desktop 请求并保持本地链接的 `desktop=1` 上下文 | 页面业务渲染 |
| `apps/desktop/adapters/tauri/` | 窗口、菜单栏、PTY、本地 Web 服务启动与恢复 | Module 业务规则 |
| `apps/local-host/src/project-catalog-contract.ts` | 目录库现行干净 v1 契约（已退役的 `goal_desktop_panels`、`goal_desktop_panel_aliases` 不在基线内） | Desktop 不再建这两张表；现行终端记录由平台 `plugin_terminal_panels` 持有 |
| `apps/desktop/src-tauri/` | Cargo/Tauri 配置、权限和打包资源 | Desktop 业务源码 |

旧 `src/desktop/` 与 `src/web/desktop-shell.ts` 已删除；caller 使用 `@molis-ai/molis-work-app-desktop`。

## 3. 与其他边界怎样合作

- Projects Module 只拥有 Project 身份和正式事实；终端记录是平台的启动终端服务的（`apps/local-host/src/plugin-terminal-panels.ts`），不进入 Projects Module。
- Private Work Context 拥有 Runtime workspace 关联与绑定映射（旧 Work Session 已下线，外部 AI 会话归 `horizontal/sessions`）；终端记录只保存终端到稳定 work context 的别名。
- Runtime Host 拥有通用 Runtime stream、重连和中断；当前工作台终端的连接在 `apps/workbench/src/terminal/connection.ts`，接 `apps/local-host/src/pty-socket.ts`。Tauri 仍登记原生 PTY 命令，其消费用途与 IPC 可达范围另待实探，不能以登记代替现行动线。
- Workbench 提供共享页面壳；Local Host 注入主题与语言。所有桌面原生界面文字（菜单栏与 tooltip、Drop Wheel、macOS 原生选目录面板、Shelf 通知、启动失败占位页与 launcher 错误）统一消费 `NativeLanguage` 词包投影与 Home 语言偏好（支持 `zh` / `en` / `ja` 并可扩展至 N 语种）；**严禁新增语言布尔开关（如已退役的 `ENGLISH: AtomicBool`）**，禁止向用户暴露 `宿主`、`Runtime payload`、`pnpm install:local` 等内部词或开发命令；`native_set_locale` 切换语言时同步更新菜单项、菜单栏状态标题与 tooltip。
- Feed Native Plugin 拥有外部内容脱敏规则；现行对象工作终端由平台 `system.work-terminal` 按各插件声明的 `work_prompt` 组装推进提示，Desktop 不复制业务或脱敏规则。

## 4. 当前真实能力

AP4 保持并迁移了以下既有能力：

- Desktop 启动、关闭隐藏、窗口恢复和本地服务重连。
- Codex、Claude Code、OpenCode、Pi、Grok 与自定义命令的启动配方。
- 面板打开/退出/重开/关闭、Session alias、Project 关联和 PTY 生命周期。
- 菜单栏图标（「打开／退出」）、主题与中 / 英 / 日三语 `NativeLanguage` 投影（随 `native_set_locale` 实时刷新菜单项、状态标题、tooltip 与 Drop Wheel，启动失败页读取 Home 保存的语言偏好）。菜单栏的工作胶囊在第 44 批删除（PEQ-13）：它只画 Goals 的内容，插件同等以后不再由外壳替一个插件出面；以后重做见 `specs/BACKLOG.md` 的 BL-capsule-redo。
- 内置 Molis Work Runtime 的版本比较、升级安装与 owned service 配置修复。
- Tauri command 的显式 permission allowlist。

当前产品没有系统级通知实现：界面中的通知按钮原本就是“暂不可用”的禁用占位。Desktop 本身也没有独立的 Tauri Keychain adapter；平台的密钥与凭据后端由 Local Host 经 `packages/storage/src/adapters/file-secret-store.ts`（`FileSecretStore`）统一接线管理——在 macOS 默认启用 `keychain+aes-gcm` 后端，隔离测试与显式文件模式下通过 `MOLIS_WORK_SECRET_BACKEND=file` 落盘 `security/secrets.json`。AP4 不把不存在的功能伪装成已迁入。将来实现系统通知或 App 自更新时，应作为 `apps/desktop/adapters/tauri/` 的受控 adapter 接入，但权限策略和业务判断仍由调用它的正式 owner 决定。

## 5. 当前退出与发布状态

原混合 Tauri main.rs 已按窗口、菜单、服务、面板等职责拆分；旧 Desktop 转发、Catalog 面板兼容方法与 Web Capsule 文件均已删除，原生胶囊窗口在第 44 批删除。旧面板服务、启动配方及退役的 `goal_desktop_panels` 表均已移除；现行对象工作终端由平台 `system.work-terminal` / `plugin_terminal_panels` 承接，Session 与 Runtime 规则归各 owner。

`apps/desktop/src-tauri/` 保留 Cargo/Tauri 发布配置和资源。最终 App、DMG、zip 与 ad-hoc 签名已构建，DMG 安装至临时目录后真实启动、退出并恢复原服务。没有升级现用安装，也未进行 Developer ID 公证或公开发布。

历史分工见 [AP4](../../specs/molis-work-architecture-reorganization/ap4-validation.md)，最终证据见 [Cutover 验证](../../specs/molis-work-architecture-reorganization/cutover-validation.md)。

## 本轮原生修复的验证边界

Shelf 抓网页、收文件的热键在主线程捕获原前台应用；浏览器读取固定到该 bundle，复制事件固定到该 pid。进程、网络、文件 IO 和复制等待在 worker，AppKit 操作与结果呈现回主线程；在途收取不重复启动。文件复制保存所有 pasteboard item/type，读取首次可观察的新版本；没有变化不读取旧文件，恢复只改仍是该捕获版本的板，后来复制优先。完整类型、中文/空格 URL、无复制和交错写入的回归在 `shelf_clipboard_macos.rs`，只使用独立命名板与仓库夹具，不访问用户的 general pasteboard（W2-18-CLIPBOARD-01/02）。

W2-18-HOTKEY-IO-01 的实操需排原生时段：隔离 Home/确认属于夹具的 4173 服务、独立浏览器 profile 中的受控网页和临时文件，令网页请求/automation/Host 响应延迟，检查收取期间 main/toggle 仍能响应、结果与原应用一致、超时可读且无重复入库。此实操不得借用真实用户标签、剪贴板、文件或凭据；复制分支只用上述命名板回归。源码移动到 worker、Cargo 编译或普通浏览器测试都不能代替这个窗口响应证据。本轮安装/打包验收另记，历史 AP4 验收不自动覆盖本次修改。
