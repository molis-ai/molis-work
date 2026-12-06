# Desktop App 与 Tauri 边界

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：`?desktop=1` URL 穿透已根治（`D6-01`，见第 2 节「桌面窗口怎样认出自己」），Desktop 壳补齐落盘轮转日志替代 `Stdio::null()`、企业代理/CA 与 `scutil --proxy` 继承、WebView 缩放与窗口记忆、按 `MOLIS_WORK_HOME` 单实例锁、`mailto:` 放行、Dock/全屏修复、原生文件选择器、去除遗留升级等待态及 3→1 HTTP 栈（`BLIND-01`～`08`），`drop_wheel.rs` 改由通用 `capture.drop_targets` 驱动（`C10`），严格保留桌面端二进制全屏更新确认页本体（`D-40` B）。
> 本文中涉及旧拖放/启动约定的描述仅为过渡期现役记录，将于 `113-6`～`113-8` 随代码同步更新。

状态：AP4/DV4/Cutover 已迁入并完成本地 App/DMG 安装和真实窗口验收；本轮未做公开发布或公证
公开 package：`@molis-ai/molis-work-app-desktop`

## 1. 大白话说明

Desktop 是 Molis Work 在 macOS 上的“外壳和控制台”。它负责开窗口、启动本地服务、在菜单栏放一个只有「打开／退出」的图标，并在本地服务暂时不可用时恢复连接。它不判断 Goal 是否完成、不保存 Project 正式事实，也不复制 Feed、Session 或其他 Module 的业务规则。

例如，一个声明了 `terminal:run` 的插件在自己的命令里开终端时：

1. 插件调平台的启动终端服务（`services.terminal`，S-103）；平台按插件声明与调用者授权放行。
2. 平台按配方生成命令与环境变量，在项目关联的工作目录或插件的主人文件目录里起进程，记下终端（`plugin_terminal_panels`）；撤权、插件停用或卸载时平台立即终止存活进程。
3. 页面终端经受保护的 `/pty` WebSocket 只附着、输入、改尺寸；这个通道不起进程。Desktop 不参与这条线，Tauri Adapter 控制窗口和原生入口。

按对象开的工作终端这一层已按决定 77 删除；人用的工作终端入口以后在个人助理里（`117-10`）。

## 2. 代码各管什么

| 路径 | 职责 | 不负责 |
| --- | --- | --- |
| `apps/desktop/src/shell.ts` | 页面里的桌面脚本：在 App 自己的窗口里给页面挂上原生布局标记，并接上原生账号、外部链接与置物架的桥 | 页面业务渲染；地址与服务端渲染不分桌面和浏览器 |
| `apps/desktop/adapters/tauri/` | 窗口、菜单栏、PTY、本地 Web 服务启动与恢复 | Module 业务规则 |
| `apps/local-host/src/project-catalog-contract.ts` | 目录库现行干净 v1 契约（已退役的 `goal_desktop_panels`、`goal_desktop_panel_aliases` 不在基线内） | Desktop 不再建这两张表；现行终端记录由平台 `plugin_terminal_panels` 持有 |
| `apps/desktop/src-tauri/` | Cargo/Tauri 配置、权限和打包资源 | Desktop 业务源码 |

旧 `src/desktop/` 与 `src/web/desktop-shell.ts` 已删除；caller 使用 `@molis-ai/molis-work-app-desktop`。

### 桌面窗口怎样认出自己（`D6-01`）

- 主窗口建窗时由 Tauri `initialization_script` 注入一行标记（`apps/desktop/adapters/tauri/src/main.rs` 的 `NATIVE_WINDOW_MARK`）：在任何页面脚本之前设 `globalThis.molisWorkNativeDesktop = true`，并给 `<html>` 挂 `data-native-desktop="true"`。只注入主框架，插件的 `srcdoc` 帧拿不到。
- 页面头部的桌面脚本（`NATIVE_DESKTOP_BOOTSTRAP_SCRIPT`）只认这个标记：有标记才挂原生布局与窗口安全区；有 Tauri 桥（`__TAURI__`）才接原生账号、外部链接、置物架与全屏同步。浏览器里它什么都不做。
- 地址不带任何桌面参数，Host 也不区分桌面请求：同一个地址在桌面与浏览器里渲染同一份 HTML，窗口拖动区属性（`data-tauri-drag-region`）一律写上，浏览器里不起作用。只在桌面才有的控件（如「运行与更新」里的回退按钮）随页面一起渲染、默认隐藏，由页面脚本在有 Tauri 桥时露出。
- 样式只认 `html[data-native-desktop="true"]`，不在 `body` 上另挂一份。

## 3. 与其他边界怎样合作

- Projects Module 只拥有 Project 身份和正式事实；终端记录是平台的启动终端服务的（`apps/local-host/src/plugin-terminal-panels.ts`），不进入 Projects Module。
- Private Work Context 拥有 Runtime workspace 关联与绑定映射（旧 Work Session 已下线，外部 AI 会话归 `horizontal/sessions`）；终端记录只保存终端到稳定 work context 的别名。
- Runtime Host 拥有通用 Runtime stream、重连和中断；当前工作台终端的连接在 `apps/workbench/src/terminal/connection.ts`，接 `apps/local-host/src/pty-socket.ts`。Tauri 仍登记原生 PTY 命令，其消费用途与 IPC 可达范围另待实探，不能以登记代替现行动线。
- Workbench 提供共享页面壳；Local Host 注入主题与语言。所有桌面原生界面文字（菜单栏与 tooltip、Drop Wheel、macOS 原生选目录面板、Shelf 通知、启动失败占位页与 launcher 错误）统一消费 `NativeLanguage` 词包投影与 Home 语言偏好（支持 `zh` / `en` / `ja` 并可扩展至 N 语种）；**严禁新增语言布尔开关（如已退役的 `ENGLISH: AtomicBool`）**，禁止向用户暴露 `宿主`、`Runtime payload`、`pnpm install:local` 等内部词或开发命令；`native_set_locale` 切换语言时同步更新菜单项、菜单栏状态标题与 tooltip。
- Feed Native Plugin 拥有外部内容脱敏规则，Desktop 不复制业务或脱敏规则。

## 4. 当前真实能力

AP4 保持并迁移了以下既有能力：

- Desktop 启动、关闭隐藏、窗口恢复和本地服务重连。
- Codex、Claude Code、OpenCode、Pi、Grok 与自定义命令的启动配方。
- 面板打开/退出/重开/关闭、Session alias、Project 关联和 PTY 生命周期。
- 菜单栏图标（「打开／退出」）、主题与中 / 英 / 日三语 `NativeLanguage` 投影（随 `native_set_locale` 实时刷新菜单项、状态标题、tooltip 与 Drop Wheel，启动失败页读取 Home 保存的语言偏好）。菜单栏的工作胶囊在第 44 批删除（PEQ-13）：它只画 Goals 的内容，插件同等以后不再由外壳替一个插件出面；以后重做见 `specs/BACKLOG.md` 的 BL-capsule-redo。
- 内置 Molis Work Runtime 的版本比较、升级安装与 owned service 配置修复。
- Tauri command 的显式 permission allowlist。
- 本机服务的输出（第 113 批 `BLIND-01`）：桌面拉起的服务把 stdout/stderr 直接写到 Home 的 `logs/desktop-host.log`（目录 0700、文件 0600、追加写），超过 5 MiB 时内容移到 `desktop-host.log.1` 并清空原文件，最多两份；菜单栏有「打开日志文件夹」。桌面不往里写任何东西（`C-02`）。
- 启动环境（`BLIND-02`）：从访达或 Dock 打开时，只从登录 shell 读一份固定名单（`PATH`、`HTTP(S)_PROXY`、`ALL_PROXY`、`NO_PROXY` 及其小写写法、`NODE_EXTRA_CA_CERTS`、`SSL_CERT_FILE`、`SSL_CERT_DIR`、`OLLAMA_HOST`，外部 AI 工具的数据目录 `CODEX_HOME`、`XDG_CONFIG_HOME`、`GH_CONFIG_DIR`、`GH_HOST`），没有就用 App 自己的环境；哪儿都没有代理时取系统代理（`scutil --proxy` 的 HTTP/HTTPS 代理，回环地址不走代理；只配了 SOCKS 时不传，宿主的 HTTP 客户端用不了 SOCKS，照旧直连）。名单之外的变量不从登录 shell 读（`C-06`）。桌面起服务时先清空环境，只放回一份白名单（`runtime_env.rs` 的 `ALLOWED`，S-desktop-host-environment）：`PATH`、`HOME`、`USER`、`LOGNAME`、`SHELL`、`TMPDIR`、`LANG`、`LC_*`、`SSH_AUTH_SOCK`（终端里的 ssh-agent）、`NVM_DIR`、`NVM_BIN`、`MOLIS_WORK_DEVELOPER_MODE`、`MOLIS_WORK_DEBUG`，再加上面那 17 个名字；`MOLIS_WORK_HOME` 由桌面自己设。看着像凭据的名字（`*_API_KEY`、`*_SECRET`、`*_TOKEN`）就算落在 `LC_*` 前缀下也不放。App 启动时带着的其他变量（别的 `MOLIS_WORK_*`、`NODE_OPTIONS`、`DYLD_*` 等）都不会传给服务。
- 窗口与缩放（`BLIND-03`）：「显示」菜单有「实际大小 ⌘0 / 放大 ⌘+ / 缩小 ⌘-」；缩放级别、窗口位置、大小与最大化状态记在 `config/desktop.json`，下次打开按原样恢复，位置已不在任何显示器上就用默认位置。`config/desktop.json` 每项单独读、写一项不动其他项，不再按格式版本号拒读（`BLIND-08`）。
- 一个 Home 一个桌面（`BLIND-04`）：桌面持有 Home 的 `run/desktop.lock` 并在 `run/desktop.sock` 上等待；同一 Home 再打开一次，会让已在运行的桌面把窗口拿到前面，然后自己退出。隔离测试 Home 各有各的锁，可以同时运行。
- 外部链接（`BLIND-05`）：除不带账号密码的 http/https 外，也放行格式严格的 `mailto:`（一个或多个普通地址，本地部分只含 `[A-Za-z0-9._+-]`；按原样重建，只留 `subject`、`body` 和全是普通地址的 `cc`，`attach`、`bcc` 与其他字段丢掉）；`javascript:`、`file:`、`data:` 和带凭据的地址仍拒（`C-03`）。按绝对路径交给系统打开程序（macOS `/usr/bin/open`、Linux 等 `/usr/bin/xdg-open`）后立即返回，不阻塞 IPC。
- Dock 与全屏（`BLIND-06`）：点 Dock 图标、菜单栏「打开」或再次启动时，服务已停就重新拉起，窗口隐藏或最小化就恢复；全屏时关窗口先退出全屏、等系统过渡完再隐藏，不留黑色空桌面。
- 选文件（`BLIND-07`）：插件页的选文件弹层里，搜索结果在文件名下显示所在文件夹（从个人目录起算），并有「从访达中选择…」打开系统文件选择器；选中的文件和搜索结果一样进放行名单，5 分钟内可读（`selected_file.rs` 的 `ADMIT_TTL`），Home 里的文件不能选（`C-03`）；本人自己选中的 `~/.ssh` 下的文件或真实 `.env` 照样能选（用户 2026-12-01 裁决，见 `packages/contracts/src/platform/credential-paths.ts`）。
- 与本机服务通信（`BLIND-08`）：账号桥、Shelf 与工作准备的上传共用一个 HTTP/1.1 客户端（`loopback_http.rs`），每个请求都先在同一条连接上核对服务持有本 Home 的控制密钥，再发令牌和内容。

当前产品没有系统级通知实现：界面中的通知按钮原本就是“暂不可用”的禁用占位。Desktop 本身也没有独立的 Tauri Keychain adapter；平台的密钥与凭据后端由 Local Host 经 `packages/storage/src/adapters/file-secret-store.ts`（`FileSecretStore`）统一接线管理——在 macOS 默认启用 `keychain+aes-gcm` 后端，隔离测试与显式文件模式下通过 `MOLIS_WORK_SECRET_BACKEND=file` 落盘 `security/secrets.json`。AP4 不把不存在的功能伪装成已迁入。将来实现系统通知或 App 自更新时，应作为 `apps/desktop/adapters/tauri/` 的受控 adapter 接入，但权限策略和业务判断仍由调用它的正式 owner 决定。

## 5. 当前退出与发布状态

原混合 Tauri main.rs 已按窗口、菜单、服务、面板等职责拆分；旧 Desktop 转发、Catalog 面板兼容方法与 Web Capsule 文件均已删除，原生胶囊窗口在第 44 批删除。旧面板服务、启动配方及退役的 `goal_desktop_panels` 表均已移除；插件终端由平台启动终端服务与 `plugin_terminal_panels` 承接，Session 与 Runtime 规则归各 owner。

`apps/desktop/src-tauri/` 保留 Cargo/Tauri 发布配置和资源。最终 App、DMG、zip 与 ad-hoc 签名已构建，DMG 安装至临时目录后真实启动、退出并恢复原服务。没有升级现用安装，也未进行 Developer ID 公证或公开发布。

历史分工见 [AP4](../../specs/molis-work-architecture-reorganization/ap4-validation.md)，最终证据见 [Cutover 验证](../../specs/molis-work-architecture-reorganization/cutover-validation.md)。

## 本轮原生修复的验证边界

Shelf 抓网页、收文件的热键在主线程捕获原前台应用；浏览器读取固定到该 bundle，复制事件固定到该 pid。进程、网络、文件 IO 和复制等待在 worker，AppKit 操作与结果呈现回主线程；在途收取不重复启动。文件复制保存所有 pasteboard item/type，读取首次可观察的新版本；没有变化不读取旧文件，恢复只改仍是该捕获版本的板，后来复制优先。完整类型、中文/空格 URL、无复制和交错写入的回归在 `shelf_clipboard_macos.rs`，只使用独立命名板与仓库夹具，不访问用户的 general pasteboard（W2-18-CLIPBOARD-01/02）。

W2-18-HOTKEY-IO-01 的实操需排原生时段：隔离 Home/确认属于夹具的 4173 服务、独立浏览器 profile 中的受控网页和临时文件，令网页请求/automation/Host 响应延迟，检查收取期间 main/toggle 仍能响应、结果与原应用一致、超时可读且无重复入库。此实操不得借用真实用户标签、剪贴板、文件或凭据；复制分支只用上述命名板回归。源码移动到 worker、Cargo 编译或普通浏览器测试都不能代替这个窗口响应证据。本轮安装/打包验收另记，历史 AP4 验收不自动覆盖本次修改。
