# Molis Work

> **2026-11-28 决定 70 / 2026-11-30 决定 74 过渡口径声明**：全部新代码与评审遵循 [`AGENTS.md`](AGENTS.md)、[决定 70](specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)、[瘦身总规范](specs/slimming-and-unified-permissions/spec.md)与[决定 74](specs/post-anticorruption-roadmap/reference/decisions.md#decision-74)。
> 核心方向：只守 `C-01..C-12` 12 条硬安全底线与不干涉原则；插件彻底大一统（唯一 UUID、全员独立分区库 WAL、单扩展进程 `ExtensionHost`、按需懒加载 `srcdoc`、零运行期签名与插件版本）；全栈权限收口唯一长期 `UnifiedPermissionService`（含同域跨能力默认放行 `scope_default`）；Plugin Studio 重塑为特化 Coding Agent；模型侧提示词与系统技能统一为英文单份正文＋正文哈希（第 127 批 `horizontal/prompts`）。
> 下文若残留旧库版本拒开、Home 级插件库、发布者签名、Seatbelt 沙箱或 `tooling/versions.json` 表述，仅为 `113-2`～`113-8`／`127` 随代码同步清理前的过渡记录。

[English](README.md) | **简体中文**

Molis Work 是本地优先的 **Agent OS**、**人机与团队协作工作台**及**多插件能力基座**：你、内置助理与外部 AI Runtime 在同一处围绕项目与主线推进目标、会话、信息流、代码、文档和日程，每项业务事实由其所属插件或模块保存（当前以单 Home 本机协作为主，团队共享项目与团队记忆在演进中）。

平台提供一个 Home 的常驻宿主、统一的动作目录与授权护栏、插件运行时、工作台外壳、同一个 Prologue AI 运行时（个人助理、子代理、后台任务、记忆、工作记录、技能与能力包）及项目指导、外部 AI 会话接入、主线/事项线、可信用户决定、逐项认可与对象工作终端等平台协作能力。每个项目可以[按需添加插件](#一个基座按需添加插件)。置物架由工作台提供，随时可在右栏打开。插件的能力登记在同一个动作目录，页面、助理、工作流和外部 MCP 客户端都从这里按授权调用。

Goals 插件对付长程任务常见的失败：新 Session 看不到上一轮，原目标被局部决定改掉，“完成了”只是一句话、没法核对。缺的不是更聪明的模型，而是一份所有 Runtime 都能对着记账的项目事实：已确认的 Goal、怎么拆的、卡在哪、凭什么算完成。

Molis Work 把这份记录放在本地。Codex、Claude Code、OpenCode 或其他已接入的 Harness，读写的是同一份 Goal。重大变化由你确认。不用追问模型，也能看到事情推进到哪里。

它不捆绑模型：模型和密钥在设置里配置，助理和 Coding、Schedule、插件创作工作台等插件经同一 Home 的 Prologue Runtime 调用；外部 Harness 照常经 MCP 读写，Molis Work 不替你分派工作。

更完整的推导见公众号文章（链接待发布）：*[placeholder — 公众号文章待发布]*。草稿：[从对话态事实到账本态事实](https://github.com/adeptify/article/blob/main/AI%E9%95%BF%E7%A8%8B%E4%BB%BB%E5%8A%A1-%E4%BB%8E%E5%AF%B9%E8%AF%9D%E6%80%81%E4%BA%8B%E5%AE%9E%E5%88%B0%E8%B4%A6%E6%9C%AC%E6%80%81%E4%BA%8B%E5%AE%9E.md)。

## 三种使用方式

同一份项目，三种界面。

### 桌面端

独立的 macOS 窗口：聚焦一条 Goal，再打开始终属于它的终端。

<p align="center">
  <img src="docs/screenshots/showcase/desktop-focus-zh-dark.jpg" width="32%" alt="Molis Work 桌面端：在 Goal 导航旁聚焦一条 Goal">
  <img src="docs/screenshots/showcase/harness-runtime-zh-dark.jpg" width="32%" alt="Molis Work：绑定到当前 Goal 的终端">
</p>

<p align="center">
  <sub><b>Goal 工作台</b> · 历史 Goal 界面，不是当前事件正文 &nbsp;·&nbsp; <b>Goal 绑定 TUI</b> · 终端属于这条 Goal</sub>
</p>

### Harness 里

把 Molis Work 放在 Harness 的侧边浏览器里，对话继续在同一个窗口里进行。窄：Goal 列表。宽：当前 Goal 和它的 TUI。

<p align="center">
  <a href="docs/screenshots/showcase/harness-narrow-zh-dark.jpg"><img src="docs/screenshots/showcase/harness-narrow-zh-dark.jpg" width="32%" alt="Harness 侧栏：Goal 列表"></a>
  <a href="docs/screenshots/showcase/harness-runtime-zh-dark.jpg"><img src="docs/screenshots/showcase/harness-runtime-zh-dark.jpg" width="65%" alt="Harness 侧栏：当前 Goal 与绑定 TUI"></a>
</p>

<p align="center">
  <sub><b>窄版</b> · 对话旁边的 Goal 列表 &nbsp;·&nbsp; <b>宽版</b> · 当前 Goal 和绑定到它的 TUI</sub>
</p>

### Web

同一份本地项目也可以在浏览器里打开。Web 和桌面端共用 `~/.molis-work` 里的数据。

![Molis Work Web：Goal Tree（历史工作台界面）](docs/screenshots/showcase/web-workspace-zh-dark.jpg)

以上截图展示的是工作台、Goal 列表、绑定终端和 macOS 状态栏。它们是历史产品界面，不是当前 Goal 事件正文。当前 Goal 以文档打开：标题、预期结果、当前状态说明、要求和时间线，事件在时间线里就地展开；终端在页头的开关里。

内置启动配方覆盖 Codex、Claude Code、OpenCode、Pi Agent、Grok Build。其他 Harness 可以通过 Molis Work 的 MCP 与已授权动作工具读写同一项目。

### 现在的工作台

<p align="center">
  <img src="docs/screenshots/soft-workbench/home-zh.jpg" width="49%" alt="项目首页：今天的工作、横向日期条、正在推进的 Goal 与当天事件，右边是随手记和手边的内容">
  <img src="docs/screenshots/soft-workbench/goals-zh.jpg" width="49%" alt="目标：Goal 以文档打开，左边是 Goal 树，终端在一个开关之外">
</p>
<p align="center">
  <img src="docs/screenshots/soft-workbench/feed-zh.jpg" width="49%" alt="信息流：左边一列文章卡片，右边是阅读页">
  <img src="docs/screenshots/soft-workbench/onboarding-zh.jpg" width="49%" alt="首次使用：一个窗口，左边是问题和选项，右边是实时预览">
</p>
<p align="center">
  <img src="docs/screenshots/soft-workbench/home-dark-zh.jpg" width="66%" alt="深色模式下的项目首页">
  <img src="docs/screenshots/soft-workbench/phone-zh.jpg" width="22%" alt="手机宽度下的项目首页与两行底栏">
</p>
<p align="center">
  <sub>截图来自当前源码与演示数据。雾蓝桌面上是一张连续的工作面，全局导航和统一对话都在底栏。所有页面共用一套图标、一套字号阶梯、四档动效时长，深色模式分三层。视觉规范见 <a href="DESIGN.md">DESIGN.md</a>。</sub>
</p>

## 核心功能

每项都用大白话说：怎么用，解决什么问题。

### 一个基座，按需添加插件

个人空间和项目都可以在插件切换器里添加或移除内置插件，包括 Goals、Inbox、Feed、Schedule 和 Coding 一族（新项目不再默认安装 Goals，移除后数据保留、重新添加恢复）；Jelly（日历与笔记）、待办、Pages、灵光、Cognia 可以分别在个人空间和项目中启用，内容按分区保存。置物架由工作台提供，随时可在右栏打开。插件的能力登记在同一个动作目录，页面、助理、工作流和外部 MCP 客户端都从这里按授权调用。项目指导、可信用户决定、逐项认可、对象工作终端和成果库由平台提供。下面几节介绍按需添加的 Goals 插件功能。

### 看清目标、已经做成了什么，以及下一步

点开一条 Goal。不翻聊天记录，也应能回答三件事：要得到什么、已经做成了什么、下一步做什么。父 Goal 可以记录自己的整合或验收；子 Goal 数量不能证明父目标已经完成。

### 看清谁依赖谁

列表不够用的时候看关系图。父子表示结构；B 要用 A 的结果，这条依赖会参与B的正式完成判断，但B仍能先记录准备和部分工作。需求变了，能看见下游哪些工作受影响，而不用把整棵树重新讲一遍。

### 改题要你点头

Runtime 可以把新工作和新依赖写成结构提案，也可以记下阻塞完成的问题，但不能悄悄替换已经约定的结果或降低要求，也不能自填 user 身份。可信用户决定由 Host Web 或管理入口记录。决定卡片列出问题、作决定的原因、建议依据和每个选择的影响。

### 终端跟着工作对象走

从任何声明了 `work_terminals` 的插件对象（如一条 Goal）打开 Codex、Claude Code 或自定义命令。这个终端一直属于该对象 — 后来再切换焦点，不会把它偷偷改绑走，也不会自动发送。父 Goal 仍可以记录整合工作；有子 Goal 不等于父目标已经完成。

macOS 上，顶部菜单栏的 Molis Work 图标提供快捷「打开／退出」本地工作台入口。

### “完成了”得能核对

完成不是对话里的一句话。普通报告保存部分结果和来源。支持、反证或未知只更新相关要求；普通支持不会自动完成。显式收尾会检查当前约定、真实支持和适用阻塞。已记录不等于完成已生效。没有要求时也可以工作，但不能宣称完成。

要求可以按需设置为“必须由人验收”，Runtime报告不能替代这个决定。完成或取消后，可以说明原因明确继续；与当前结论无关的补充不会悄悄重开目标。

干活时冒出来的普通补充，用 **记一笔** 贴到当前这条 Goal 上。承诺、授权或完成要求的变化走事件表单或可信用户决定，不会因为写在输入框里就偷偷生效。

### 告诉 Runtime 这个项目该怎么拆

新意图可以直接保存，先记普通笔记，不必先选规划或登记类型。需要结构化结果时再定义局部类型。规划方法已作为系统自带技能包进入平台技能目录，由助理在拆解工作时按需选用；Goals 专注维护目标关系、图结构检查与需求变化影响。改树仍然是提案，要你确认。

### 接入 Runtime 是一次明确操作

不接 Runtime，Molis Work 本身就是完整的工作台：插件照常可用，Goal 也可以手工推进。只有当你希望 Codex、Claude Code 等直接读取和推进项目内容时，才去接入。接入配置先预览，你确认后才修改；失败会回滚。普通Goal笔记和报告沿用已有工作授权。接入之后要 **新开一个 Session** — 工具只在 Session 启动时加载。

## 3 分钟体验

### macOS Desktop（待公开发布）

截至 2026-11-07，产品与内置插件版本已复位为开发统一起点 0.1.0，尚未发布；开发机的真实 Home 已按这个起点干净重建。原 v0.3.0 候选保留为历史记录；已经发布的 GoalBoard v0.2.0 只有源码，不能用它代表本文的开发中功能。现在试用请按下节从源码运行。发布范围与验证缺口见 [0.1.0 候选记录](docs/releases/v0.1.0.md)。

公开安装包发布后，从 [GitHub Releases](https://github.com/molis-ai/molis-work/releases) 按实际附件选择与你的 Mac 匹配的 DMG：

- Apple Silicon（M1/M2/M3/M4…）：`macos-arm64`
- Intel Mac：`macos-x64`

打开 DMG，把 Molis Work 拖入 Applications 后直接启动。Desktop 已内置 Node 与 Molis Work Runtime；首次打开会把 Core 安装到 `~/.molis-work` 并启动同一套本地工作台，不要求先安装 Node、pnpm 或克隆仓库。升级 App 不会改写已有项目和历史。

未使用 Developer ID 签名和 Apple 公证的开发构建仍会触发 Gatekeeper，需要在“系统设置 → 隐私与安全性”中明确允许；正式发布流水线配置证书后会生成签名并公证的同名产物。

### 从源码体验

需要 Node.js 24.15.x（确切版本写在 `.nvmrc`）、pnpm，以及 macOS（常驻 Web 服务目前使用 LaunchAgent；其他系统可以前台启动 Web）。

```bash
git clone https://github.com/molis-ai/molis-work.git
cd molis-work
pnpm install --frozen-lockfile

# 构建并安装到 ~/.molis-work
pnpm install:local

# macOS：安装常驻 Web 服务
"$HOME/.molis-work/bin/molis-work" service install --home "$HOME/.molis-work" --confirm

# 创建与用户数据分开的可重建示例
"$HOME/.molis-work/bin/molis-work" demo create --confirm
```

打开 `http://127.0.0.1:4173`，进入示例项目。然后在“设置 → AI 与执行工具”中预览并确认所需接入，再**新开一个 Runtime Session**：

> 使用 Molis Work 连接示例项目，打开一条 Goal，并告诉我当前判断、已经做成了什么、下一步和完成要求。

Runtime 只在 Session 启动时读取 MCP 和 Skill，因此刚完成接入后需要新开 Session。

### 一键启动（开发日常）

仓库检出后的日常入口是根目录的 `Start.sh`：按显式指定的账号环境（`dev` 或 `test`）在 `http://127.0.0.1:4207` 启动隔离 Home（`~/.molis-work-environments/<env>`）的本地 Work 宿主。启动前需先完成构建（`pnpm install --frozen-lockfile && pnpm build`），也可以用 `pnpm dev` 直接启动 `dev` 环境。

```bash
./Start.sh --env dev            # 连接本地 Auth（http://127.0.0.1:8787）与 dev Home
./Start.sh --env dev --desktop  # 同上，并同步启动 Tauri 桌面壳
./Start.sh --env test           # 连接远端测试 Auth（https://auth.test.molis.ai）与 test Home
pnpm dev                        # 等同于 ./Start.sh --env dev
```

### 构建、安装和启动 macOS Desktop

```bash
# 开发态源码运行
pnpm desktop

# 构建当前架构的 DMG 与 App zip
pnpm desktop:build:macos

# 安装刚构建的 DMG 到 ~/Applications 并启动
pnpm desktop:install:macos

# 以后直接启动已安装 App
pnpm desktop:start:macos
```

每个架构单独打包，是因为 Molis Work 的 PTY native addon 必须和 Node、Mac CPU 架构一致（项目库的 SQLite 已随 Node 内置，不再是原生模块）。发布 workflow 目前只能手动触发（自动 `v*` tag 触发已暂停），它分别构建 Apple Silicon 与 Intel DMG；只有签名和公证成功才会发布公开 Release，凭据只从 GitHub Secrets 读取，不进入仓库。

## 产品边界

- 内容保存在本机 Home 的 SQLite 里（分区主库和各插件声明的分区独立库）；Molis Work 不捆绑模型。
- 打开页面不会自动绑定 Session、启动 Runtime 或发送命令。
- Runtime 接入、终端启动和正式 Goal 变化都需要明确操作或确认。
- 当前工作统一使用事件记录。产品处于开发前阶段（Clean v1，零存量、零迁移、零历史格式兼容）：仅保留单 Home 独占写锁、`CREATE TABLE IF NOT EXISTS` 幂等建表与多端真并发冲突出口（`C-12`），开发期存储结构变动直接清空重建本机开发 Home，不保留旧库升级路径；旧 Claim/Run/Evidence/Review 历史与 V3 导入均已移除。
- Molis Work 是插件基座加多插件的工作平台：各插件管理自己的事实（Goals 管 Goal 与收尾），不替代 Harness 或 Agent Orchestration。
- v0.2.0 引入事件工作流并退役旧 Runtime 写协议（见[发布说明](docs/releases/v0.2.0.md)）；此后 main 已按开发前 Clean v1 口径移除旧库升级路径，发布说明里的升级步骤不再适用。公开 macOS 安装包仍待 Developer ID 签名与 Apple 公证完成后提供。

## 更多文档

- [按任务找文档](docs/README.md)：使用产品、开发插件、修改平台、发布维护与接续任务。
- [架构 SSOT 与迁移归属](docs/SSOT-MATRIX.md)
- [安装与维护](docs/installation.md)
- [运行时协议](docs/runtime.md)
- [MCP 接入](docs/mcp.md)
- [CLI 与开发](docs/cli-and-development.md)
- [Plugin 开发 Skill](skills/molis-plugin-dev/SKILL.md)

当前需求和剩余事项见[规格书索引](specs/README.md)与[统一待办](specs/BACKLOG.md)。[0.1.x Bug 卡台账](docs/molis-work-bug-cards.md)仅作历史记录，其中的工作流程已退役。

## License

Molis Work 采用专有的 **Molis AI 合作源码许可**，完整条款见 [LICENSE](LICENSE)。合法取得的软件可用于个人或组织内部工作；获准合作方可在约定范围内阅读、修改源码。对外销售或分发软件及其衍生版、基于它们提供收费服务或转授权，均须事先取得实际著作权人或其合法授权代表的**明确书面授权**。

Molis AI 目前是项目/组织名称，主体公司尚未设立；未来公司须取得相关权利或合法授权后才能授予许可。参与贡献不自动转让版权。第三方许可、用户独立创作的成果及旧版本已合法授予的权利不受本次切换影响。这是向合作方开放源码的模式，不是 OSI 定义的开源许可。
