# 全仓体验瘦身、统一轻量权限服务层与防线前移总规范

状态：在做的（2026-11-28 决定 70 批准，随第 113 批实施）

本规范是 Molis Work 与上游 Molis Prologue 双仓全量瘦身、统一轻量权限服务层收口、开发规范防线前移、Zero Dead Code 清零与测试/门禁/CI 提速的持久化单一事实来源，由路线书[决定 70](../post-anticorruption-roadmap/reference/decisions.md#decision-70)确立，并通过[第 113 批](../post-anticorruption-roadmap/reference/batches/113.md)（`113-1` ～ `113-8`）分步实施。上游 `molis-prologue` 的 163 项逐模块施工明细由上游仓库 `docs/slices/slimming-batch-113.md` 承接。

---

## 一、产品总纲、核心铁律、保留边界与 12 条硬安全底线

### 1.1 四大产品原则与六大核心铁律

**四大终极目标**：① **更好用、更易用**；② **限制更少（只守 12 条真安全底线）**；③ **交互与权限更简洁统一**；④ **运行与 CI 全面提速**。

| # | 铁律名称 | 刚性执行标准 |
| :---: | :--- | :--- |
| **1** | **只守 12 条真安全底线（Bucket C `C-01` ～ `C-12`）** | 运行期硬拦截、`403`/`409` 阻断、`SIGKILL` 强杀、前置弹窗与只读锁**只能服务于 Bucket C 12 条硬安全底线或防真实不可逆外部损毁**；其余无意义运行期限制、机械强杀、单机 CAS、必填理由、人工冷却/TTL、审美/格式拒存与冗长确认流一律彻底拆除或大幅放宽。 |
| **2** | **防线左移（Shift-Left · L1 / L2 / L3 分层）** | **L1（真安全底线 `C-01..C-12`）** 运行期绝对硬强制；**L2（工程质量与规范）**——代码质量、SQL 索引与分页、长耗时 `AbortSignal` 协作取消、外观语义令牌、状态机声明整洁性、跨动作引用与多语覆盖——全部前移至双仓 `AGENTS.md`、`docs/system/DEVELOPMENT-REQUIREMENTS.md`、`skills/molis-plugin-dev/`、`skills/molis-design-ui/`、`skills/molis-prologue-ai/`、Plugin Studio 提示词与构建期校验，绝不转嫁为终端用户运行期强杀或拒存；**L3（用户体验与自由度）**——日常工作流默认宽松顺滑放开＋即时生效＋一键撤销 / 温和事后提醒。 |
| **3** | **运行期限制三问准入门槛** | 任何 PR 只要想在运行期新增一条拦截报错、强杀超时、确认弹窗、只读锁、冷却死区或拒存/拒装规则，作者与评审必须书面通过三问，**任一不成立即驳回**：① 是否直接守住 `C-01..C-12` 真安全底线之一，或防范真实不可逆外部损毁？② 能否前移到开发规范、插件/设计 Skill、创作台模板或构建期检查？③ 能否改为「默认宽松放开＋即时生效＋一键撤销/温和提醒」，或经 `UnifiedPermissionService` 原地一次记住？ |
| **4** | **目录权限极简两层模型 + 统一轻量权限服务层（`UnifiedPermissionService`）** | 本机只要用户经操作系统给 Molis Work 授权，即默认目录可访问（仅守 `~/.ssh`/真私钥/真实 `.env`/`../` 越界红线）；在此之上，项目内仅为每个关联目录提供轻量化「只读 / 可读写」两档开关。将散落全栈的 **22 套**碎片权限/委托/授权/确认子系统（联动 Prologue 内部 **12 处**碎片权限门）收口为唯一的 `UnifiedPermissionService`；严禁再在外部私建平行 `*-authority.ts` / `*-policy.ts` / `*-grants.ts`。 |
| **5** | **裁撤即零死代码 + 测试准入三不写（Zero Dead Code）** | 凡拆除或松绑的限制、检查与冗余流程，**严禁保留关闭开关、注释块、`if (false)` 或空转胶水**；同一批次/PR 内连根删净对应业务死代码、废弃适配胶水、废弃错误码、孤儿三语词条、伪安全 `S-*.md`、形式主义门禁与锁限旧测试。测试与门禁执行「三不写」：① 不写源码/文档/注释正则、机械行数/语句数计数或一次性收口清单测试/门禁；② 不写整句中文文案与整段 HTML/CSS 字符串硬锁；③ 不写 1–2 用例碎片微文件、不把非 Bucket C 业务摩擦塞进 `S-*`/`test:security`，核心 `.e2e.test.ts` 必文件级 `before()` 复用单个 Chrome 且零 `≥500ms` 硬 `sleep`。 |
| **6** | **精准排期：`109` 之后立刻执行第 `113` 批** | 严守 `D-54` 绝不打断在途 `109-2`/`109-3`；在 **`109` 完成后、`110` 开工前**插入第 `113` 批（`109 → 113 → 110 → 111 → 91/104/105 → 43..90 → REL → SRV`）。其中 `113-1`（纯文档/决定 70/规范与 Skill 前移/需求图同步）零等待立即先行，与 `109` 零代码冲突；`113-2` 先行解绑形式主义门禁后再推进业务瘦身。 |

### 1.2 严守的 5 项用户保留边界与工作流留用裁决（100% 忠实执行）

| 拍板 | 严守边界（不得越权改动） | 协同落法与防偏硬裁决 |
| :---: | :--- | :--- |
| **`D-12`** | **保留第 `111` 批（UPP 星型版本化 Push）与 `69`/`70` 批核心规格原案**。 | `111-1`/`111-2` 全部推送语义（不预记三步、确定性 ID、`push_superseded` 全留本机+只同步最新 1 版、>256 KiB Blob Handle 分片、CAS GC 保护、14 插件宣言）原样保留；仅因 `113-4`（`D-65`）将内置分区插件表并入分区单库，内置提交自然由 3 库减负为 2 库原子提交（第三方沙箱 `databases.partition` 仍留 3 库）。 |
| **`D-13` (B)** | **个人助理默认仍看不见各项目**；仅在设置页加一键总开关「允许个人助理读我全部个人项目（含新建项目）的摘要」，**读正文仍按次弹窗询问**。 | 严格落地该审慎 B 方案；同步拆除隐蔽缺陷 `AST-29`（切换总览字段时抹空整段历史对话），确保总开关仅约束后续读取、不毁历史。 |
| **`D-40` (B)** | **严格保留首次启动多步引导向导与全屏更新确认页本体**；仅改三项：**新建项目就地秒建 ＋ 空闲按 `⌘Q` 直接退出不弹窗 ＋ 补回轻量菜单栏托盘状态速览**。 | **显式废止/驳回二轮工作台审查 `WB-19` 中「更新改顶部轻条」子句！** 任何实施 PR 不得删除或降级全屏更新确认页与首跑多步向导本体；仅落地 `WB-19` 中的就地秒建项目（去建项强勾 `user_confirmed`）、去掉 `OwnedIdle` 空闲 `⌘Q` `NSAlert`、修复首页待办 `openItem: () => {}` 空函数与删除 160ms 人为延迟。 |
| **`D-54`** | **绝不打断在途 `109-2` / `109-3`**；合入后再进入代码瘦身。 | `113-1` 仅触文档、路线书、规范、Skill 与 Studio 提示词，与 `109` 零文件重叠；`113-2` ～ `113-8` 严格排在 `109-1` ～ `109-3` 全部合入之后，并在 `113-3` 顺接复核 `109-2` 迁入 `plugins/native/git/` 后的 Git 并发写锁与 `git_head_sha`。 |
| **`D-62`（协同 `91`）** | **`D-62`（真 SSE/缓存/Coding 压缩）与第 `91` 批及 Prologue 无重复协同**；`D-55` M1 解绑慢审 OAuth；`D-56` `SRV-1..8` 排在个人主力打磨后（决定 24）。 | **`113-7`** 完成上游 `molis-prologue` 唯一一次 `vendor/prologue-sdk/` 换包（吃进 `#142..#146` 与窗口 A1/A3、删除 A4 过激熔断器）；**`113-6`** 修通 `AH-25` 跨协议切模型并默认启用已验证模板 `prompt_cache: "best-effort"`；**`91-2..4`** 零重复换包，专攻 60 FPS SSE、首轮 Prompt 4–8K 与废 Coding 40%/60% 永久摘要锁（改 75%–80% + `compaction-checkpoint`）。 |
| **保留 `roadmap-board-sync.yml`** | **明确保留 `.github/workflows/roadmap-board-sync.yml`** 维系 Issue `#1743` 与在线需求图同步。 | 显式覆盖测试/门禁二轮审查原删除建议；Molis Work 保留 4 份工作流（`ci.yml`、`full-suite.yml`、`release-macos.yml`、`roadmap-board-sync.yml`），仅在 `113-2` 删除 `visual-audit.yml`。 |

### 1.3 零妥协的 12 条硬安全底线（Bucket C 标准编号 `C-01` ～ `C-12`）

以下 12 条构成双仓不可配掉、不可插件绕过的硬安全笼子，在全部瘦身改造中 **100% 保持原力**（全仓统一采用此规范编号 `C-01` ～ `C-12`，不再使用其他缩编序号）：

| 编号 | 硬安全底线 | 必须守住的刚性语义（与解除的误伤界限） |
| :---: | :--- | :--- |
| **`C-01`** | **回环监听、Origin/CSRF 与点击劫持防护** | `127.0.0.1` 绑定、Host/Origin 校验、CSRF 防护、IPC 首次 HMAC 鉴权防恶意网页远程接管（仅删本机 30 分钟强制 403、8 小时强断流与 500ms 吞点死区）。 |
| **`C-02`** | **密钥与凭据全程隔离** | API Key / OAuth Token / 原生凭据永不进 JS 域、模型上下文、前端、日志、记忆与未加密云同步；取消即清飞行中 `useTokens`；剪贴板跳过密码管理器。 |
| **`C-03`** | **路径穿越与真敏感目录红线** | `realpath`/`O_NOFOLLOW` 硬拦 `../` 与软链逃逸；硬保 `~/.ssh`、真私钥（非 `.pub`）、真实 `.env`（非 `.env.example`）、`.git` 对象库与系统关键目录（`rm -rf /`）；外链禁 `javascript:`/`data:`/`vbscript:`（放行 `mailto:`/`vscode://`/`obsidian://`/`slack://`）。 |
| **`C-04`** | **AI 与第三方插件 SSRF 防护** | 硬拦云元数据 `169.254.169.254` 与未授权内网探测，跨 Host 重定向剥 `Authorization`/`Cookie`（区分发起者：放行用户亲手粘贴的内网/本地 URL 与用户自配局域网 Ollama/MCP）。 |
| **`C-05`** | **指令与不可信数据分层、防注入与防 XSS** | 模型永不自批入库、永不从输入读 `actor_id`；HTML 渲染统一走 `escapeHtml` 取代荒谬的标点/正文正则封杀。 |
| **`C-06`** | **命令执行 `shell: false`、防 PATH 劫持与注入环境净化** | 禁用 shell 拼接，硬拦 `LD_*`/`DYLD_*`/`NODE_OPTIONS`/`*_SECRET` 与 `.`/相对 `PATH`（停止误杀 `CLAUDE*`/`CODEX_*`/`PNPM_*`/`NODE_EXTRA_CA_CERTS`/`RUST_LOG` 等正常研发变量）。 |
| **`C-07`** | **桌面操控密码框/钥匙串/系统授权/真实 PID 自身窗硬隔离（`113-8` 重点补强）** | 拆除标题含 `"Molis Work"` 子串罢工、1.5s 罚站、10 分钟离开停机与 Terminal/IDE 永锁，升级为**按真实 OS PID 识别 Molis 自身确认窗 ＋ 密码管理器/钥匙串/支付银行/系统鉴权硬隔离 ＋ 一键急停即时中断**。 |
| **`C-08`** | **真正不可逆外部写副作用单链防静默重放** | 公开外发、支付、删远端数据、远端 `git push --force`/AI 代发 PR 必过副作用单链；仅当确实存在回执丢失的外部**写**副作用才进对账（纯只读/确定性 pre-commit 失败绝不锁仓）。 |
| **`C-09`** | **取消 / 撤权 / 停用后零业务写入与迟到结果隔离** | `AbortSignal`、`beforeEffect()` 与显式撤权即时阻断后续业务写盘；迟到流帧与旧句柄绝不改写已终结或被替换的 Run。 |
| **`C-10`** | **陌生第三方签名插件沙箱与签名吊销** | 第三方与创作台包 100% 守 OS 沙箱（动态探测 Node dylib）与 `srcdoc` iframe 隔离、禁 npm lifecycle `scripts`、无声明即无权、高危权限首次清晰告知与随时吊销/恢复；仅对随宿主同源签名的官方内置核心面采用轻量同源渲染（`D-66`）。 |
| **`C-11`** | **权限求交只收窄不扩权地板与跨账号/跨分区隔离** | `Global ∩ Project ∩ Session` 与 `父 Run ∩ 子代理` 只收窄不静默扩权；切号清缓存、隔离跨账号与未来团队共享数据。 |
| **`C-12`** | **单 Home 写锁、真并发防静默损坏与旧版不强写新版库** | 保留单 Home 写入独占锁、同步主版本门禁与多端真并发冲突时的「覆盖/载入最新/另存副本」出口（删单机伪 CAS 锁与页签冻结）。 |

---

## 二、目录极简两层模型与统一轻量权限服务层（`UnifiedPermissionService`）

### 2.1 本机目录极简两层模型（决定 70 / `D-10` 深化）

1. **第一层（OS 授权即默认可读）**：只要用户通过操作系统授予 Molis Work 访问某个本机目录，该目录默认可直接读取与检索（仅受 `C-03` `~/.ssh`/真私钥/真实 `.env`/`../` 越界红线约束）；自动静默刷新过期 macOS security-scoped bookmark，默认可读项目 `AGENTS.md`，支持给目录设默认绑定项目。
2. **第二层（项目内每目录独立「只读 / 可读写」两档开关）**：
   - 彻底废除「全项目只能有唯一 1 个输出目录、其余全是只读输入（`projects.directory_input_only`）」「每项目 4 个目录硬顶」「目录 inode/device 变动静默撤权」与「跨子代理重复目录授权仪式」；
   - 项目内每个关联目录各自独立配置一个轻量开关：**「只读」**或**「可读写」**；
   - 支持以只读方式挂载他项目输出目录、原目录仍存在时直接改指向、在只读目录打开只读终端、重克隆同路径一键重新确认、软链接界面明确展示真实路径（`realpath`）。
   - 同步彻底删除 `apps/workbench/src/browser/project-directory-chooser.ts`、`apps/workbench/src/browser/terminal/client-guard.ts` 与伪安全不变量 `S-directory-output-only`。

### 2.2 统一轻量权限服务层总体架构与 `22 → 1` 收口映射

```mermaid
flowchart TD
  Callers["全部执行入口\nUI 直操作 / 助理 / 子代理 / Coding / Git / 终端 / MCP / 插件 / 定时任务 / 浏览器 / Computer Use"]
  UPS["UnifiedPermissionService.evaluate(req)\n唯一裁决入口 · 单表持久 + 事件失效缓存"]
  L0["Layer 0 · Bucket C 硬安全地板 (C-01..C-12)\n永不可配 / 永不可绕过 -> 命中直接 deny"]
  L1["Layer 1 · 本机目录极简两层模型\nOS 授权默认可读 + 项目级每目录 只读 / 可读写"]
  L2["Layer 2 · 唯一策略表与 5 组人话档位\n规则覆盖: rule > project > global (地板只收窄不扩权)"]
  PRO["Prologue 唯一薄适配器\n对接 effect-policy 4 级链 + memory.authorize(req)"]
  OUT1["allow (直接放行 · 零弹窗)"]
  OUT2["prompt_once (单次轻卡 · 批量逐项勾选 / 原地记住)"]
  OUT3["deny (明确 floorId · 零静默失败)"]
  UI["设置 › 权限与放行 (唯一管理页)\n热生效 · 放宽不杀在途 · 撤权即时停写"]

  Callers --> UPS
  UPS --> L0
  L0 -- "通过地板" --> L1
  L0 -- "触发安全红线" --> OUT3
  L1 --> L2
  L2 --> OUT1
  L2 --> OUT2
  L2 --> OUT3
  UPS <--> PRO
  UI <--> UPS
```

> **`109-2` / `109-3` 合入后的最新路径说明（严格对齐 `D-54`）**：`109-2` 已/将把 `apps/local-host/src/workspace-git*.ts` 迁入 `plugins/native/git/` 并消除硬编码 `prologue-git.ts`；`109-3` 已/将删除 `home-package-admission.ts`、`scripts/gates/dual-instance.mjs`、`S-48`/`S-74` 与 `project_reach`/`projects:reach`。以下 `22 → 1` 收口与 Zero Dead Code 清理均基于 `109` 合入后的树状路径执行，已由 `109-3` 退役的旧文件无需二次删除，Git 权限与恢复逻辑直接在 `plugins/native/git/` 落实。

| 收口层级 | 被彻底取代/吸收的原全栈 22 套碎片体系 | 新策略规则与同步删除的死模块 |
| --- | --- | --- |
| **Layer 0：硬安全地板** | ① Desktop 5 份路径锁 Capability + 双跑 HMAC；② `computer-policy`/`app-tiers`/1.5s 罚站/10m 离开停机；③ `plugin-page-authority`/`home-page-authority` 30m 403 + 8h 断流 | Capability 合并为 1 份 `default.json` 放开多受管窗；Computer Use 只守 `C-07`（密码管理器/钥匙串/鉴权窗/真实 PID）；删 30m/8h TTL 仅守 `C-01`。 |
| **Layer 1：目录两层模型** | ④ 项目目录分裂模型（唯一输出/只读输入/`tool_brought`/inode/4 槽）；⑤ 工作终端仅限本人与 `readOnlyGuard` | OS 授权默认可读 + 项目内每目录「只读 / 可读写」开关；整删 `project-directory-chooser.ts`、`terminal/client-guard.ts` 与 `S-directory-output-only`。 |
| **Layer 2A：项目信任与 Git/命令** | ⑥ Runtime 静态 `untrusted`/`ask` 表；⑦ Agent 工作委托账本 9 文件；⑧ 审阅队列与精确 `argv` 记住键；⑨ 项目审批单向棘轮与 10m 草稿；⑩ 本地 Git 与检查点独立审批（`109-2` 后位于 `plugins/native/git/`） | **项目两档清晰切换**：谨慎模式 vs 高效工作区模式（工作区内自动读写 + 自动跑安全测试/管道/构建与预授权写后检查）；**人类 UI 点 Git/文件/终端/回退免批直行**；批量审批逐项勾选；整删 `delegations*.ts`、`prologue-work-delegation.ts`、`prologue-git-recovery.ts`、`project-review-commands.ts`。 |
| **Layer 2B：助理/任务/授权页** | ⑪ 助理 `undo` 强绑确认；⑫ 助理工作权限 4 文件；⑬ 多账号终身单选锁；⑭ 6 重 `WeakSet` 入口门；⑮ 授权管理 6 主人拼盘；⑯ 后台任务 Task Grants；⑰ 自动化采纳与首页 `WeakMap` 门 | 助理/子代理/定时任务统一三档（只读 / 需确认 / 自动放行）；删 Schedule 文件 vs 业务互斥；纯只读子代理免批继承父只读权；跨插件安排自动带最小读权；单条原子 `PATCH` 消全局冲突哈希；整删 `plugin-consent-settings-entry.ts`、`task-grant-*.ts`、`assistant-work-permission-http.ts`、`automation-adoption-authority.ts`。 |
| **Layer 2C：插件/MCP/浏览器/记忆/会话** | ⑱ MCP 精确权限数/可选字段吊销 + 后台 3 遍扫盘；⑲ 插件安装/发布者信任（注：`project_reach` 与 `home-package-admission.ts` 由 `109-3` 提前退役）；⑳ 浏览器 `sites.json` fail-closed 与焦点全等审卡；㉑ 记忆 7 下拉矩阵与 251L `prologue-memory-authority.ts`；㉒ 外部会话双闸门与全量覆写撤权 | 官方/自建免签名仪式、陌生第三方原地一次确认、减权/兼容升级无缝延续；MCP 按服务信任 `readOnlyHint` + 单工具记住 + `110-3` 个人空间首次原地弹窗；浏览器放行+记住单次原子落盘；外部会话单开关；记忆去 7 下拉矩阵，严守 `D-13` B。 |
| **Prologue 12 门 → 1 薄适配** | Prologue 内部 12 处碎片权限门（`effect-policy` 9 层 + `OWNER_TOOL_ASK` `WeakSet`、47 工具滥标 `mutate-external`、目录 6 重仪式、`context/screening`、`memory` 7 回调、`envelope-scope` 拓扑门、`HostGrants`、`ui-control`、`data-source` 等） | Prologue 收口为 **4 级 `effect-policy` 评估 Port**（硬底线 → 显式拒绝 → 已批/记住允许 → 轻量姿态默认）+ 单一 `memory.authorize(req)`；Molis Work 用 **1 个薄适配器**接入 `UnifiedPermissionService`。 |

### 2.3 唯一管理页 5 组人话策略与 6 条工程不变量

唯一管理页（「设置 › 权限与放行」）只暴露 5 组人话策略：① **本机目录轻量信任**（OS 授权默认可读 + 每目录只读/可读写）；② **项目 AI 信任档位**（谨慎模式 vs 高效工作区模式，人类 UI 一律免批直行）；③ **外部能力轻放行**（MCP 按服务信任 `readOnlyHint` + 单工具记住 + 个人空间首次原地弹窗；外部会话单开关；浏览器/电脑只守 `C-07`）；④ **定时任务与子代理轻授权**（无互斥锁、纯只读子代理免批继承父权、跨插件自动带最小读权）；⑤ **原地一次同意与逐条勾选批量审批**（首次信任发布者/目录/MCP 空间全部原地完成，绝不把用户踢去设置页）。

**6 条核心工程不变量**：① 人类可信 HTTP 会话直操作免二次审批/免填理由；② 放宽权限即时生效绝不杀在途 Run，撤权通过同步失效事件立刻阻断后续写（`C-09`）；③ 所有开关按 `(scope, subject, capability)` 原子 `PATCH`，彻底消灭全局 SHA-256 冲突锁与漏传撤权；④ 同信任发布者小升级与 MCP 新增可选字段无缝延续授权；⑤ `Global ∩ Project ∩ Session` 严格守住收窄地板（`C-11`）；⑥ 严禁在 `UnifiedPermissionService` 之外再新建任何平行 `*-authority.ts` / `*-policy.ts` / `*-grants.ts`。

### 2.4 `UnifiedPermissionService` 公开 API 合同草案

```ts
// 落点：升级演进现有 horizontal/project-approvals 为唯一轻量权限服务层，同步吸收并删空碎片权限文件
export type PermissionActor =
  | { kind: "human"; sessionId: string } // 仅来自 HTTP 可信会话，永不读用户输入
  | { kind: "assistant" | "subagent" | "schedule" | "plugin" | "mcp"; id: string; parentRunId?: string };

export type EffectClass = "read" | "local_write" | "exec" | "external_send" | "destructive";

export interface PermissionRequest {
  actor: PermissionActor;
  scope: { kind: "home" } | { kind: "partition"; partitionId: string };
  resource: {
    kind: "directory" | "action" | "command" | "mcp" | "browser" | "computer" | "memory" | "session" | "plugin";
    target: string;
  };
  effect: EffectClass;
  metadata?: { commandPrefix?: string; siteOrigin?: string; batchId?: string; publisherId?: string };
}

export type PermissionDecision =
  | { verdict: "allow"; matchedRuleId?: string }
  | { verdict: "prompt_once"; promptKey: string; batchable: boolean; rememberScopes: Array<"once" | "session" | "project" | "always"> }
  | { verdict: "deny"; floorId: `C-${string}` | "policy_denied"; reasonKey: string };

export interface UnifiedPermissionService {
  evaluate(req: PermissionRequest): PermissionDecision; // 内存事件失效缓存，零同步扫盘
  setDirectoryAccess(partitionId: string, dirId: string, mode: "read-only" | "read-write"): Promise<void>;
  setProjectTrustTier(partitionId: string, tier: "cautious" | "workspace-auto"): Promise<void>;
  grantInPlace(input: {
    scope: PermissionRequest["scope"];
    subject: string;
    capability: string;
    duration: "once" | "session" | "project" | "always";
  }): Promise<void>;
  patchToggle(input: { scope: PermissionRequest["scope"]; key: string; enabled: boolean }): Promise<void>;
  revoke(ruleId: string): Promise<void>; // 触发同步失效事件 -> 即时阻断后续写 (C-09)
  onRevoked(listener: (ev: { scopeKey: string; ruleId: string }) => void): () => void;
}
```

---

## 三、Pass 1 全量 102 项逐条追溯矩阵（零遗漏基线）

### 3.1 Bucket A：`D-01` ～ `D-68`（68 / 68 全量拍板与全部子条款）

| 编号 | 定调 | 主落点 ＋ 协同批次 | 完整交付条款 |
| :---: | :---: | :--- | :--- |
| **D-01** | A | **`113-6`** + `45-1`, `57`, `83`, `REL-5` | 保留助理/场景包引导；直接新建项目默认带常用预设卡片（推荐 Docs+Todo+Schedule，可自定义或选空白）；第三方插件支持沿用上次权限勾选。同步修正 `83` 与 `REL-5` 中「空白分区默认仅开 Schedule」的旧表述。 |
| **D-02** | A | **`113-5`** + `73-A`, `82-B` | 按来源分级（官方随包/本机自造免签名仪式，陌生第三方在当前外壳抽屉原地确认信任）；**场景包补装合并为一张确认单**；**技能包默认装完即开＋整包开关**（双实例机制由 `109-3` 退役）。 |
| **D-03** | A | **`113-5`** | 以向后兼容子集校验替代 `sameJson` 逐字比对，平台新增可选字段不破坏旧签名插件启动。 |
| **D-04** | A | **`113-5`** (Work) + **`113-7`** (Prologue) | Work（`113-5`）：隔离态允许原地升级自救保配置、semver 小版默认兼容、留 1 份旧包一键回退、**清数据卸载解锁重选安装范围**、**收拢卸载文案**；**Prologue（`113-7`）：补齐插件原子升级**（覆盖 `plugin-install.test.ts`）。 |
| **D-05** | A | **`113-5`** + **`113-3`** | `memory_scene` 热注册免重启软件；停用去红框改即时生效＋撤销条；批量勾选权限点一次应用；全局/Home 插件一次安装授权＋排除表；插件崩溃不把用户提示词改成 `disabled`。 |
| **D-06** | A | **`113-1`** (Skill/Prompt) + **`113-5`** + `48-1`, `68`, `82`, `83` | 自动补 `states`/`icon` 默认值；拆硬门（安全/打包/启停）与软门（脆 UI 验收降为提醒＋提供「仍要试装」按钮）；发布并更新合为一键；修复 `BL-245`（创作台接通统一 `ask-user`）。 |
| **D-07** | A | **`113-1`** (`AGENTS.md`/Skill) + **`113-5`** + `48-5`, `BL-state-machine-migration` | 状态机改按需自愿申报；运行期仅硬拦越权非法状态转移，清单次要展示微差降级告警绝不导致插件启动崩溃。 |
| **D-08** | 彻底推翻 | **`113-1`** + **`113-5`** + **`113-8`** | 彻底拆除 60s 累计 CPU `SIGKILL`、3s SQL 强杀、单次取消杀进程组、禁 `IF NOT EXISTS`/日期函数与 macOS-only Seatbelt；落地 §4.2 六阶段重设计，质量约束全面前移。 |
| **D-09** | A | **`113-5`** + **`113-6`** (`AST-21`/`PA-05`) | 多文档插件保存报告弹选择菜单（按 `provider_id` 精确路由，删除 `found !== "one"` 硬失败）；第三方产出/设置加 `plugin_id` 前缀防撞车；连接器冲突单插件隔离绝不拖垮宿主启动。 |
| **D-10** | A（升级为目录两层模型） | **`113-1`** + **`113-3`** | 落实 §2.1 本机目录极简两层模型：OS 授权默认可读（自动刷 bookmark、默认读 `AGENTS.md`、支持目录默认项目绑定）；项目内每目录独立「只读 / 可读写」开关（拆唯一输出、4 槽、inode 静默撤权）；支持只读挂他项目输出、原目录还在时改指向、只读目录开只读终端、重克隆一键重确认、软链展示真实路径。 |
| **D-11** | A | **`113-6`** + `113-4` (`DSK-17`) | ① 默认开放 Shelf `copy_out`；② 补齐内置插件成果输入与过程项一键定版；③ 跨项目只读引用定版成果（`MOD-CL-01`）；④ **原文件统一落 Home 级 CAS 去重（停止 base64 塞进各项目 SQLite）**；⑤ 放宽 2MB/32MB 与按模型窗口动态缩放资料读取。 |
| **D-12** | **C（保留原案）** | **`111`** (`111-1..3`), `69`, `70` | 100% 严守现行第 `111` 批星型版本化推送原案（仅因 `D-65` 并表自然由 3 库减负为 2 库提交，第三方沙箱留 3 库）。 |
| **D-13** | **B（审慎放开）** | **`113-6`** + `52-1`, `64-3` | 个人助理默认看不见各项目；设置页加一键总开关「允许个人助理读我全部个人项目（含新建项目）的摘要」；读正文仍按次弹窗询问；同步拆除 `AST-29` 切换字段抹空历史对话缺陷。 |
| **D-14** | A | **`113-6`** | ① 跨项目搬运遇未开插件同窗一键顺便启用；② 整项目复制允许跳过缺失/断链（放开 Home 复制、删二次 50K 位级 SHA-256 锁、提供 `carry_unsettled` 出口，`J2-01`）；③ 能力包（Kit）页原地可改并支持自定义组包。 |
| **D-15** | A | **`113-1`** + **`113-6`** (Work) + **`113-7`** (Prologue) + `64-1`, `89-C` | Work（`113-6`）：兼容连字符与多行 YAML、项目目录与软链直导、**Coding 支持点名外部手动技能与共享通用规划技能**、每轮自动技能按篇幅预算控制或提至 8 个；**Prologue（`113-7`）：Git 安装支持分支/标签解析锁定、文档正则扫描改醒目确认**（`PL-29`/`PL-30`）。 |
| **D-16** | 彻底拆除 + 全局巡检 | **`113-6`** + **`113-1`** + **`113-8`** | 彻底去除自写 Skill 强制打包签名/LLM 回放/开项目限制改轻量文件夹秒存；全系统 §4.3 所列 **12 类用户自有资产**全量一步直存＋撤销。 |
| **D-17** | A | **`113-1`** (`AGENTS.md`) + **`113-3`** + **`113-6`** + `60-1` | `@会话` 实时带入脱敏正文；合并两道授权开关为一项收归 `UnifiedPermissionService`；放行 `-` 搜索词；支持按需扫描原文件或本机脱敏临时索引（`113-6` 落现役热修，`60-1` 落完整 Sessions 控制）。 |
| **D-18** | A | **`113-6`** + `63A-1/2` | 明说「记住」直写＋撤销轻提示；实用自动记住默认档；14 天未用改归档不删；90 天改平滑降权不停用；**支持跨项目复制记忆**；`63A` 空闲攒批提炼；Zone 4 尾部即刻覆写；同步拆 5–10 步 2PC / 200+ 槽 / 1500 字弃学 / 7 字段 `stat` 变砖。 |
| **D-19** | A | **`113-6`** (Work) + **`113-7`** (`HP-21`/`HP-26`) + `62-2` | ① 按发起者区分：AI/插件严防内网 SSRF（`C-04`），**用户本人亲手粘贴链接允许抓取公司内网/本地 URL**（`J3-02` 支持 `.md`/JSON/PDF 与真实状态码）；② **尊重系统代理并彻底去除 `dns.google` 硬连 6 秒卡顿**（联动 Prologue `HP-26` 删 `.no_proxy()`）。 |
| **D-20** | A | **`113-3`** (Work) + **`113-7`** (Prologue) + `105-1` | Work（`113-3` + `105-1`）：项目两档信任、Shell AST 放行安全测试/管道/串联、写后检查预授权合并跑、并行审批逐项勾选；**Prologue（`113-7`）：放开工作区内安全 `rm`/本地脚本与研发环境变量（删 `host-command-hard-deny.test.ts`、改 Rust `processes.rs`、`HP-23`）、64KB 超长输出留头+尾（`T-05`）**。 |
| **D-21** | A | **`113-3`**（`109-2` 后位于 `plugins/native/git/`） | 区分人类 UI 点击（本地可逆 Git 免批直行）与 AI/远端/破坏操作（push/force/reset 审批且 TTL 24h）；放开 >256KB/图片/autocrlf/Monorepo 子目录；根治 `J6-01` pre-commit 永锁与 `J6-02` Worktree 6 重死锁。 |
| **D-22** | A | **`113-3`** (Work) + **`113-7`** (Prologue MCP) + `110-3`, `62-1A/2` | Work：按 MCP 服务开关信任 `readOnlyHint`、单工具记住免问、可选参数自动刷新不吊销、原处重登、`62-2` 沾染区分不可逆外发与私域草稿按回合收敛、`110-3` 个人空间进首次原地弹窗；**Prologue（`113-7`）：同步修 `HP-10..16` 与 MCP Schema/注解处理**。 |
| **D-23** | 彻底拆除 | **`113-3`** + **`113-8`** | 彻底取消定时任务「读文件 vs 读业务数据」互斥与默认清零只读权限；整删 `task-grant-*.ts` 并入 `UnifiedPermissionService`。 |
| **D-24** | 彻底拆除 | **`113-3`** + **`113-6`** + **`113-8`** | 彻底取消工作委托扩权砍停在途 Run、单人改规则/退回验收/Goals 必填理由、无关规则触发全项目冲突、小升级作废及逐条枚举授权；整删 `delegations*.ts` 并入 `UnifiedPermissionService`。 |
| **D-25** | 只留安全底线 | **`113-3`** + **`113-8`** (`C-07` 补强) + `67-1B` | 仅留 `C-07`（密码管理器/钥匙串/系统授权/按真实 PID 识别自身窗＋一键急停）；拆除 `"Molis Work"` 标题子串罢工、1.5s 罚站、10s 过期、10m 离开停机、`release()` `mode` 残留、Terminal/IDE 永锁、1px 停机、整屏密码拒截。 |
| **D-26** | 彻底拆除 | **`113-3`** + `67-1B` | 侧栏浏览器补齐滚动/悬停/拖拽/受控下载；拆除 `#hash` 作废、`sites.json` fail-closed 封死用户自浏览、本人下载二次确认与非原子双写。 |
| **D-27** | 彻底拆除 | **`113-3`** + **`113-8`** | 彻底拆除本机 30 分钟插件页/首页 403、`grantText` 令牌、8 小时强断流、500ms 静默吞点死区（`framed-area.ts`）。 |
| **D-28** | A | **`65-0`** + Prologue Window C | 缺 OS 沙箱时诚实醒目标注＋用户知情自愿放行（不再硬锁死）；断网零代理；联网 CONNECT 隧道＋常用开发包源预设＋兼容本机 VPN/Fake-IP。 |
| **D-29** | 彻底删除 | **`113-3`** + **`113-5`** (`PC-24`) + **`113-8`** | 整删 `kernel/version-precondition.ts` 将可选 `expected_version` 强升必填；删 `pinned_revision_mismatch` 炸断 AI 与 `unreadable` 阻断归档。 |
| **D-30** | 彻底删除 | **`113-1`** (`BL-connection-card-image-key-check`/Skill) + **`113-6`** + `104-1`, `91-2` | 删 Ollama 8 位密钥拦、保存前强联网探活、5K/12K `PLUGIN_MODEL_LIMITS`（改按模型窗口动态派生）、Key 死绑 `base_url.origin` 与失效模型硬拒。 |
| **D-31** | 彻底删除 | **`113-7`** (Prologue) | 删写前必全读整文件、假测试密钥正则硬拦、`.env.example`/`credentials/` 永禁、`.gitignore` 坏行崩仓；校准 CJK Token 估算。 |
| **D-32** | 彻底删除 | **`113-7`** (Prologue) + `91-2` | 彻底删除窗口 A4 过猛防死循环误杀熔断器（含对应熔断测试）。 |
| **D-33** | 全删 + 强化 Skill | **`113-1`** (Skills/Prompts) + **`113-5`** + `45-1`, `53-2`, `71-1` | 删首页色值/`amber_usage` 禁预览、71 批暖色禁应用＋起无头 Chrome、草稿 `{pr-number}` 拒存、呈现色值拒装；规范全面前移设计/插件 Skill。 |
| **D-34** | A | **`113-5`** (`PC-03`/`PC-25`) + **`113-6`** (`AH-44`/`J5-03`) + `52-1` | 写库成功绝不因返回微差报错误导重提；去 15s 同步 LSP 格式化与整文件替换；简报失效来源行内高亮不拒存；输入校验报具体字段并宽容归一化。 |
| **D-35** | A | **`113-3`** + **`113-6`** (`MOD-AC-06`) + `53`, `66-1`, `85-1`, `BL-goal-evidence-limits` | 简化/取消复杂三档机器核验官僚，直接如实展示最近跑过的检查命令与真实结果。 |
| **D-36** | A | **`113-6`** (Work) + **`113-7`** (Prologue HTTP 400) + `55-4` | 单人规则冲突一键覆盖；Prologue HTTP 400 闭集零泄密 `providerReason` 救活溢出压缩；未连外部判断服务自动回落默认模型。 |
| **D-37** | A | **`113-6`** + `111-3` (V12), `45-1` | 收敛用户可见名词、个人空间 1–2 主随手记入口、主动助理 3 档开关、轻量事项允许目标时间、轻聊隐藏回执条、场景一屏采用。 |
| **D-38** | A | **`113-6`** (`J4-01`/`WB-11`) | 底栏默认平滑补充＋独立一键「停止」、问卷卡内提交、Coding 独立输入锚点、允许忽略失败附件发送、回答可带图/材料、删除 `assistant-reask.ts`。 |
| **D-39** | A | **`113-6`** (`J10-07`) | 19 全局设置收为 6–7 大类；双轨项同页顶部切「全局/本项目」去 302 甩跳；低频项下沉二级标签，删 `settings-running.ts` 空页签。 |
| **D-40** | **B（保留首跑与更新确认）** | **`113-6`** + `45-1` | **严格保留首次启动多步向导与全屏更新确认页本体（显式废止 `WB-19`「更新改顶部轻条」子句）**；仅改三项：新建项目就地秒建＋空闲 `⌘Q` 免弹＋轻量菜单栏托盘状态速览。 |
| **D-41** | A | **`113-1`** (`AGENTS.md`) + **`113-6`** (`DSK-09`/`WB-13`/`WB-54`) + `91-3/4` | 放开 `⌘+点击`/中键多窗多标签、5s 冷却仅拦非真人点击、标签自由拖出、宽屏记住列表展开、250ms 悬停、刚发消息永不自动折叠、Inbox 一键直收＋撤销、皮肤一点生效、归还 `⌘F`。 |
| **D-42** | A | **`113-6`** + `53`, `BL-acceptance-first-slice-limits` | ① 个人日常任务默认「一键全部认可并完成」；② 报告「不确定」改挂待复核提醒不静默作废旧认可；③ 点审阅并排展开不收起对话；④ 子任务主时间线内联折叠预览与补话。 |
| **D-43** | A | `66-2`, `85-1`, `64-2` | `66-2` 默认压成「本地检查＋1 路综合 AI 评审」（5 路/对抗改按需）；`85-1` 保持「前 4 步一页诊断方案包＋按模块自动推进」并按 `D-35` 简化证据卡；`64-2` 切页绝不自动调 LLM 重排。 |
| **D-44** | A | **`113-3`** + **`113-6`** + `43-1`, `84-A` | ① 本轮变更补全 worktree 整合与 `rm`；② **Coding 跨会话只读报告与原地预览交付物**；③ **委派可勾继承只读技能/角色**；④ 纯只读子代理默认免审批直派；⑤ **允许助理帮开空白终端（`LH-16`/`WB-18`）**；⑥ 后台并发上限可调。 |
| **D-45** | A | `SRV-1/2/4/5/6/7` + **`113-6`** (`quota.ts:5`) | 服务端按套餐配额（`113-6` 同步删客户端 `quota.ts:5` 硬断言 `100000000`）＋一键清回收站旧版＋事件驱动退避＋正文秒同步大附件按需＋新插件默认跟同步＋可选加密同步模型 Key；团队记忆发布者随时收回；共享项目默认仅项目技能去 V13 恐吓框（Mac 原生 Apple Speech 零 600MB 下载已在 `54.md` / 决定 68 / `112-1` 落实）。 |
| **D-46** | A | **`113-7`** (Prologue) | 提供官方可选标准默认件包（同模型压缩器/纯文本解析/开箱记忆预设/基础护栏）；压缩偶发抖动不杀 Run；护栏超时可配置提醒放行；截图过大自动缩图。 |
| **D-47** | A | **`113-7`** (Prologue) | 放行 `workspace-write + never`；修正 `dangerous` 预设；`plan` 放行只读 `git` 查看并支持切出顺带授写；交互进程支持一次批准本进程后续输入。 |
| **D-48** | A | **`113-7`** (Prologue) | 场景包 `packId+packVersion` 持久化与 `packResolver` 重启恢复；`toolName+declarationDigest` 取代永久进程墓碑；支持内联 `persona` 消 UUID 泄漏；子代理安全继承父授权记忆/工具；`FrozenCharacter.model` 回落与工具求交不因缺一项拒跑。 |
| **D-49** | A | **`113-7`** (Prologue) | 本机可核对文件改写重启比对磁盘指纹自动自愈（不可核实外部发信/扣款仍留人工）；关机停泊覆盖 `effect-approval` 与 `sleep` 且支持 `answerAndContinue()` 一键续跑与排队；空会话一步 `deleteIfEmpty()`。 |
| **D-50** | A | **`113-7`** (Prologue) + `62-0`, `75-A` | `probeModel` 彻底脱钩业务预算门；`cacheRead` 折算计费；提供 `priceEstimator`/开跑兜底；调松默认阈值（`maxTurns: 20`、`maxTimeoutMs: 180s`、`leaseWaitMs: 500ms`、超限夹紧）。 |
| **D-51** | A | **`113-7`** (Prologue) + `62-1A` | 系统工具拆 6–8 核心必带＋按场景扩展；藏/删未实现 `bounded-script`；开放 `pinnedToolNames`；补 `read-resource`/`grep-resource` 与 80% 资源池自动 GC；增强 `code-mode` 纯数据只读算子。 |
| **D-52** | A | **`113-7`** (Prologue) | 纯只读同生共死子代理免上板毫秒级快路径＋普通对话懒建板；事后观测 Hook 默认异步非阻塞不杀业务＋`toolFilter`＋无监听零拷贝。 |
| **D-53** | A | **`113-7`** (Prologue) | 思考/结构化默认 `best-effort` 降级与切厂商不拒跑；校准 Anthropic 思考参数矛盾；Tauri 补无密码本机 Ollama；记忆提炼逐条接收＋规范化＋向量回落关键词；彻底裁撤 `acknowledge-inputs` 官僚礼仪（`A-01`）。 |
| **D-54** | **在途不打断** | **`109`** 原样收尾 + **`113-3`** 合后复核 | 绝不打断在途 `109-2`/`109-3`；`113-1` 零代码冲突；`113-3` 在 `109` 合入后复核 `plugins/native/git/` 并发写锁与 `git_head_sha`。 |
| **D-55** | A | `REL-1-3`, `REL-5` | M1 正式版解绑 39 家慢审 OAuth，先带免长审核心服务（GitHub App/Linear/Notion/飞书＋IMAP/CalDAV/Google Drive `drive.file`）早发布，重审服务滚动上架。 |
| **D-56** | **排期令** | 全局排期 + **`113-6`** (`J10-03`) | 将瘦身提前至 `109` 之后、`110`/`111` 之前（`109 → 113 → 110 → 111 → 91/104/105 → 43..90 → REL → SRV`）；`SRV-1..8` 仍严格排在个人主力打磨后（决定 24）；本地/个人删项目与回收站互斥在 `113-6`（`J10-03`/`LH-17`）统一。 |
| **D-57** | A | `REL-4-2` (U6) + `SRV-8-2` + `73-B` + **`113-6`** (`DSK-07`/`J10-06`) | U6 改按需＋APFS `clonefile` 零拷贝＋单遍哈希＋稳定 7 天自动清快照＋失败模块一键重试；在线备份改 SQLite 热备不停写；导入 Home 秒进主界面后台建索引且跳过坏缓存；`113-6` 同步落地本机回退 APFS 克隆与按活跃账号升级。 |
| **D-58** | A（5 项全落） | **①②④ → `113-6`**（④ 兼 `67`）；**③ → `113-1`/`113-5`/`62-2/3`**；**⑤ → `REL-3-A`/`SRV-8-C`** | ① **首页「最近」纳入 Coding 与个人助理**（`113-6`）；② **开放 Coding `read-image` 工具**（`113-6`/`AH-28`）；③ **关闭 `BL-128` 注册硬拒仅留构建期警告**（`113-1` 删 BL、`113-5`、`62-2/3`）；④ **开启 `CU-G08` 局部放大**（`113-6`/`67`）；⑤ **闪退温和一键脱敏反馈条**（`REL-3-A` 本地轻提示＋`SRV-8-C` 可选上报）。 |
| **D-59** | A | **`113-1`** (删 `BL-r7-counting-gates`) + **`113-2`** + **`113-7`** + **`113-8`** + `57`, `91B-4`, `76`, `86` | 真人核心旅程集中走查清积压（`57`）；`91B-4` 静态为主＋核心 E2E；砍 `BL-r7-counting-gates` 机械计数；`76`/`86` 轻快车道；Prologue 下沉 `composition/core` 胶水并删机械行数锁。 |
| **D-60** | A（4 毛刺全修） | **①③ → `113-3`**；**②④ → `113-6`** | ① **后台满 5 任务改排队不拒单**（`113-3`/`AST-08`）；② **LSP 界面一键确认下载免手改 JSON**（`113-6`/`AH-46`）；③ **独立工作树自动/一键清理**（`113-3`/`J6-02`）；④ **CLI `setup` 一步向导**（`113-6`）。 |
| **D-61** | A | **`113-6`** (`AH-23`) + **`113-8`** + `91-2` | `reviewEnding` 加显式宣称写入前置门控（普通问答 100% 零二次模型调用，或直接整删）；`announce-guard` 仅精准脱敏泄露 ID，绝不重跑整轮。 |
| **D-62** | **A（合入 `91` 协同）** | **`113-7`** + **`113-6`** (`AH-25`) + `91-2..4` | `113-7` 完成上游 Prologue 追加写与唯一换包；`113-6` 修 `AH-25` 跨协议切模型并开启已验证模板 `prompt_cache: "best-effort"`；`91-2..4` 专攻 60 FPS SSE 与废 Coding 40%/60% 永久摘要锁。 |
| **D-63** | A | **`113-3`/`113-6`** (`GATEWAY_TOOLS.direct`) + **`113-7`** (`invokeAll`) + `91-2` | **`GATEWAY_TOOLS.direct` 去除「暂停→加密→唤醒」空转仪式**（`113-3`/`113-6`）；首轮 Prompt 瘦身至 4–8K 按需加载（`113-1` Skill + `91-2`）；互不冲突只读/轻写工具 `invokeAll` 并行（`113-7` + `91-2`）。 |
| **D-64** | A | **`113-4`** + **`113-7`** + `63-2`, `76`, `86`, `89` | 独占本机记忆长连接＋写代数缓存（`<5ms`）与坏行隔离；观测前缀 SHA-256 去重＋按日汇总＋90 天滚动清理；日常自测裁判默认 `n=1`。 |
| **D-65** | A | **`113-4`** + `110-2`, `111-1` | 同项目核心表与内置插件表合并回 `<partition>/molis-work.db` 并切回 `WAL + NORMAL`（第三方沙箱插件保留独立库，逻辑归属由 `table-owners` 静守）。 |
| **D-66** | A | **`113-5`** + `91B-1..3` | 陌生第三方与创作台插件 100% 守 `srcdoc` iframe；随宿主同源签名的官方内置核心表面改轻量同源渲染。 |
| **D-67** | A | **`113-4`** | 首屏仅渲染当前可见表面，隐藏插件按需懒加载；轻量内置插件同进程共享代码按分区切库句柄。 |
| **D-68** | A | **`113-4`** | 构建期 `esbuild`/gzip/brotli 预压缩＋指纹静态资源与字体 `immutable` 强缓存＋1MB 词典拆为外壳核心 `<80KB` 与按需包。 |

### 3.2 Bucket B：`B-01` ～ `B-22`（22 / 22 纯提速、去卡顿与修误伤 Bug 全量清单）

| 子包 | 编号 | 归属 | 精确交付内容 |
| --- | :---: | :---: | :--- |
| **B-1 桌面与本机 I/O** | **B-01** | `113-4` | Tauri `/health` 改 `BufReader`（去 200+ 次 `read(1)` syscall）、缓存控制 token、自有子进程复用租约。 |
| | **B-02** | `113-4` | Tauri 冷启动异步化：移除主线程 `/bin/zsh -l` 与 120ms 睡眠轮询，先出骨架窗、stdout 信号秒唤醒。 |
| | **B-03** | `113-4` | SQLite 边界按 `PRAGMA schema_version` 缓存免每句扫 schema；MCP 配置内存缓存免热路径 `readFileSync`；缓存 Manifest 哈希。 |
| | **B-04** | `113-4` | **修复 `host-complete-text` 连开 5 次 `models.db`**（提前结清 `104-1` 热点）、项目库先读再写双开库、提交审批重复 2 遍 `loadOffer()`。 |
| | **B-05** | `113-4` | 进程级缓存沙箱 `inspectNodeRuntime`（省一次临时 Node 冷启）；`/bin/ps` 轮询从 200ms 放宽且空闲暂停。 |
| | **B-06** | `113-4` | `ActionCallLog` 改异步追加与按大小轮转；随包插件列表按 `(mtime, size)` 缓存验签。 |
| | **B-07** | `113-4` | 合并 Git 12 次串行进程与 Stage 70+ 次进程为 2–3 次，放行纯数据缓存 `core.untrackedCache`（`109-2` 后位于 `plugins/native/git/`）。 |
| **B-2 前端与轮询** | **B-08** | `113-4` | 缓存已结束对话轮 Markdown HTML、`roundMaterials` 并行化并修 O(N²) 拼接、`offers.sweep()` 移出读路径。 |
| | **B-09** | `113-4` | 合并 iframe 1.5s 轮询 / 独立外观 SSE / 15s 助理 / 2s Schedule 为外壳唯一一条带 `{scope,topic}` 标签的防抖 SSE + 内存读缓存。 |
| | **B-10** | `113-4` | 同依赖层插件改 `Promise.all` 并发启动；`jumpToRecord` 0ms 发选择事件免干等 1.5s–10s 模拟点击。 |
| | **B-11** | `113-4` | Sessions 缓存文件 `relative_path` 免每次扫 `~/.claude/projects`；目录归属重算移后台异步免卡主线程。 |
| | **B-12** | `113-4` | OAuth 回调改轻量页去 4MB 新标签＋2s 轮询；能力包上报结果按版本缓存；权限探针改查单动作免全量 `discover()`。 |
| | **B-13** | `113-4` | 修复 `PluginInstallService.confirm()` 在基础校验前就销毁 `preview_id` 导致输错重头预览的缺陷。 |
| **B-3 明确误伤 Bug** | **B-14** | `113-4` | 修复 `ui-error-words.ts` 把 1,545 处中文错抹成万能空话、且全语言吞掉 AJV 字段校验提示的缺陷。 |
| | **B-15** | `113-4` | 统一灵光 `Enter` 发送、Feed 读取默认搜索引擎、修复桌面回退锁误拦同版新构建、后台系统指令不进聊天记录且补三语。 |
| | **B-16** | `113-4` / `113-6` | 清理 11 处原生 `window.confirm`（含裸 `confirm()`）、补齐插件弹窗 `⌘+Enter` 快捷键与窄分屏容器查询。 |
| **B-4 Prologue 纯修补** | **B-17** | `113-7` | Prologue `connectTimeoutMs` 收头撤销切空闲超时；重试等待用 `AbortSignal` 替换 20ms 轮询。 |
| | **B-18** | `113-7` | 修复 Prologue `edit` 原生 `replace` 被 `$&`/`$1`/`$$` 静默改坏代码的缺陷，多重命中报行号。 |
| | **B-19** | `113-7` | `sessions.list()` 读轻索引免串行 N+1 解密；会话搜索允许挂可选本地加密 FTS5 索引。 |
| | **B-20** | `113-7` | 修复 `LocalQueue` 24.85 天定时溢出、失败 0ms 重试风暴与单循环队头阻塞。 |
| | **B-21** | `113-7` | 后台命令 `background` 区分大输出与退出回执免误删未读项；Tauri stdio 全速抽干卸文件绝不反压憋死子进程。 |
| | **B-22** | `113-7` | `node-storage.commit()` 改为精准失效单条认证缓存（不再清空全库）；`stableStringify` 仅冻静态前缀，动态消息走原生 `JSON.stringify`。 |

---

## 四、二轮端到端深度审查核心发现、专项重设计与高优清单

### 4.1 十大 P0 / 高优系统性病灶与专项处置

1. **P0 永久死锁与无核销自砖（`113-3`/`113-5`/`113-6`/`113-7`）**：
   - `J6-01`：Git `pre-commit` 非零退出（lint 钩子/non-fast-forward）被误判 `EFFECT_RECONCILE_REQUIRED` 写入全仓互斥锁且恢复器漏接 `git-operation`/`git-worktree`/`git-integration` → 确定性失败直接报错重试，恢复器全覆盖（`109-2` 后在 `plugins/native/git/` 落实）。
   - `J8-01`：`connector-authorization-commit.ts` 在聊天续话后置 `commit_held` 扣押已完成的 OAuth/MCP 且前端零按钮 → 整删 `commit_held` 与 `connector-setup-intent.ts`，本人完成 OAuth 即时激活。
   - `ACC-01`/`ACC-02`：`horizontal/account/src/session-manager.ts` 刷 Token 前先擦旧凭据写 `"REFRESHING"` 致崩溃重启永砖 `"OFFLINE"`；`account-refresh-pages.ts` 30s 全页签登出栅栏 → 原子替换保留旧 Token、整删 228 行 `account-refresh-pages.ts`；另记 `ACC-04`（`horizontal/account/upstream/schemas.json` 归 Auth 仓库同步，须与 Auth 仓协同放开 407 处 `additionalProperties: false`）。
   - `PC-10`/`PC-26`/`MEM-02`：`project-database-statements.ts` 锁死 SQLite `"3.51.3"` + 120 Opcode + 禁 `WITH RECURSIVE`/FTS5/VIEW/TRIGGER/AUTOINCREMENT；`memory-forgetting.ts` 7 字段 `stat` 一碰即永久 `unreadable` → 整删版本号/Opcode/7 字段锁，缺库自动初始化。
   - Prologue 6 大单向死锁（`PL-07`/`PL-24`/`OM-O02`/`OM-O04`/`HP-20`/`HP-29`）：无状态 `FunctionEngine`、`LocalQueue`、慢工具 `closeDispatch`、Tauri `.json.cas`、孤立血缘边、删旧子会话砖化父会话 → 纯无状态/只读绝不进对账，所有对账态配核销/自愈出口。
2. **10+ 处付费 LLM 跑完后被快照/哈希直接销毁（`113-5`/`113-6`）**：涵盖 `modules/shelf/src/copy-checks.ts`、`lingguang/src/store.ts`、`schedule/src/wakeup.ts`、`images/src/service-job.ts`、`host-complete-text.ts`（`guardedGeneration`）、`pages/src/ai-run.ts`、`context-onboarding-service.ts`、`kernel/src/action-service.ts`（`runScene`）、`knowledge-dispatch.ts`。全部删除「无害微变作废已付费结果」逻辑，仅守 `C-09` 显式取消/撤权/停用。
3. **跨协议切模型与双端微小硬顶（`113-6`/`113-7`）**：删 `prologue-model-switch.ts` 写死 `prompt_cache !== "off"`（`AH-25`）改 `best-effort`；Prologue 47 工具 30s 超时（`T-01`）改按类 180s–600s；双端 `readBytes` 64 KiB（`HP-18`）改分块流式 20–50 MiB；Tauri `BoundedStream` 64 KiB 顶（`HP-27`）改环形缓冲；删 Tauri `.no_proxy()`（`HP-26`）；移出桌面 `context_directory_files.rs` 69 项图片/Office 封杀（`DSK-20`）；修 `shelf_drag_macos.rs` 写死 `home/shelf/` 前缀致非 Shelf 复制必败（`DSK-16`）；放宽助理 55s abort（`AH-14`）、8 轮/2 次子代理顶（`AH-11/12`）与记忆 1500 字/6 条弃学（`MEM-01`）。
4. **双仓 12 套宽正则误杀正常开发文本与 SQL（`113-5`/`113-6`/`113-7`）**：Work 侧清理 `attention-resumption/entry-shape.ts`（`FORBIDDEN_DETAIL_TOKENS` 误杀 `message_id`/`content_type`/`body_bytes`/`cursor_index`）、`home/design-check.ts`、`memory/text.ts`、`plugin-sdk/locale-pack.ts`（封 `'`/`&` 拒 `"Don't save"`/`"Q&A"`）、`git/conflicts.ts`（Markdown `=======`）、`announce-guard.ts`；Prologue 侧清理 `redact`、`envelope`、`artifact`、`app-data`、`context/screening`+`provenance`、`data-source`（封 `SELECT replace()` 与 `ON CONFLICT DO UPDATE`）。
5. **Worktree 6 重死锁、终端剥研发 Env 与单机银行级 2PC（`113-3`/`113-4`/`113-6`/`113-7`）**：修复 `J6-02`/`J6-03` Worktree 死锁与原生 `git merge/worktree`；终端 `terminal-pty-env.ts` 与 Prologue `skill/plugin/git.ts` 仅剥 `C-06` 注入/密钥键；拆除记忆 5–10 步 2PC + 200+ 槽循环（`J4-03`）、知识库逐篇串行 LLM 卡片税与假搜 `"资料"`（`J3-01`）、Tauri 翻页调 Keychain 加密明文游标（`HP-19`/`HP-29`）。
6. **插件/宿主/工作台/桌面及 10 大端到端业务流补充高优清单（`113-4`/`113-5`/`113-6`）**：
   - **原生插件与模块专项（`113-6`）**：`modules/sync-replication/src/quota.ts:5` 移除硬断言 `limitBytes !== 100000000`；`modules/shelf/src/recipes.ts:296-330` 修复 `isCompletionReport` 扔短有效回复与拒 JSON 数组；`plugins/native/risk/src/browser/client.ts:248` 去除硬编码只搜 `["goal"]` 致无 Goals 项目「关联」按钮消失及 403 整页变 `readOnly`；`plugins/native/diff/src/comparison.ts:122-135` 允许对比同项目两个不同文件夹；`plugins/native/cognia` 排除 `.git`/`node_modules` 计入 1000 文件顶并放宽 5 篇资料硬限；修 `pages` `/` `@` 失焦偷删原文与 1MB/1.5MB 冲突、`dataset`/`form` 40 列与 1MB 冲突、`feed` 删源永久墓碑/保留历史拒读/删 `rule-keep.ts`、14 插件同步精确键锁与 80+ `required: true`。
   - **宿主/工作台/桌面专项（`113-4`/`113-5`/`113-6`）**：`LH-02` 放宽全站 POST 强索幂等键与 250KB 顶；`LH-03` 删首页卡片 5m/4 窗/`canonicalJsonText` 逐字节锁；`LH-08` 插件网络保留 `link`/`x-ratelimit-*` 头；`LH-18` 支持 Windows GBK ZIP 与正确计算 `.docx` 图容；`PC-22` 创作台支持 `.npmrc` 镜像与 `>=`/`||` 传递依赖；`WB-05` 修 `connection-slot.ts` 查旧 SSR 致动态新建记录必败；`DSK-06` 消除 27 端口阻塞探测 13.5s 回退 `:0`；`DSK-12` 外链放开 `mailto:`/`vscode://`/`obsidian://`/`slack://`；`DSK-19`/`DSK-22` 放宽 32MB/5m TTL 与 4 目录槽；`DSK-02`/`DSK-03` 删 400ms `/health` 误杀存活宿主与 500ms `SIGKILL` 改 3–5s 优雅停机。
   - **9 项高/中优端到端业务流修补（`113-3`/`113-6`）**：`J1-03`（新项目待办直写免 5 跳绕个人空间 `placement.move`）；`J2-06`（单人本机 IM 拆多租户 Bootstrap/Owner 与 6 视图硬顶）；`J6-04`（看 Git Diff 不往永久成果库写垃圾 `changeset`）；`J7-06`（调度同 tick 不串行饿死准点提醒、单次抖动不永停重复任务）；`J8-03`（官方 CLI 复用已登录 `gh`/`gws` 避免单次只读起 3 进程）；`J8-04`（OAuth 断开保留自定义 App `clientSecret` 且允许重登换号）；`J9-06`（本地插件开发允许非空目录与隔离测试 Home）；`J10-03`（统一本地/个人删项目与回收站语义、允许带确认关活终端、断网不卡云回执）；`J10-06`（闲置账号 503 不连坐全站、浏览器允许回退不逼敲 CLI）。

### 4.2 `D-08` 插件全生命周期治理六阶段彻底重设计（`113-5`）

| 阶段 | 拆除的运行期痛点 | 唯一保留的 Bucket C 底线 | 重设计终态（前移 / 宽松） |
| --- | --- | --- | --- |
| **1. Studio 创作** | 10 阶段瀑布 + `3N+2` Seatbelt 跑 `tsc` + 逼个人工具三语全等 + 双遍 Chrome 9 图 390px 2px 锁发布 | 禁 npm lifecycle `scripts`；解包防目录逃逸 | 单轮合并轻检 + 默认单语；体检与多语补全改为**可选一键按钮** + 规范入 Studio 提示词 |
| **2. 清单与打包** | `parsePluginManifest` 运行期 30+ 风格校验；封闭白名单；语言包封 `'`/`&` 拒 `"Don't save"` | 基本结构防崩、无 `../` 逃逸、第三方 Ed25519 验签 | 30+ 校验前移 `molis-plugin check`；运行期极简 Postel 加载 + 渲染层 `escapeHtml` |
| **3. 安装与信任** | 本机自造包绕浏览器回传验签 3 遍 + 15m TTL + 永久锁 scope + 撤发布者永砖 | 陌生第三方首次高危权限清晰告知与原地单次确认；支持吊销与恢复 | 本机包 1 步直装热更；第三方原地一次确认；Home 插件装时定权+排除表 |
| **4. 升级与隔离** | **减权反致升级失败**；`quarantined` 禁升/禁导出；单权冷重启；SQL 升级词禁与行数回滚 | `C-09` 撤权停写、`C-12` 旧版不写新版库 | 减权直通、隔离态可原地自救/抢救导出、留 1 份旧包一键回退、热刷新授权、Clean v1 |
| **5. 沙箱与 SQLite** | SQLite 锁 `"3.51.3"`/120 Opcode/禁 CTE·FTS5；独立 SQL 子进程+50ms 轮询；60s CPU/3s SQL/stderr `SIGKILL` | 第三方 OS 沙箱（动态探测 Node dylib）、SSRF、共享库不跨表写 | 宿主安全连接 + WAL + 仅禁 `ATTACH`/`LOAD_EXTENSION`；单次取消发 cancel 帧不杀进程 |
| **6. 页面与 SDK 服务** | 30m 强制 403 + `grantText` 令牌；14 插件 80+ 非核心 `required:true`；官方核心套 `srcdoc` iframe | `C-01` 回环/CSRF、`C-05` XSS、`C-10` 第三方 `srcdoc` 隔离 | 删 30m TTL；非核心按需降级；**官方内置同源轻渲染（`D-66`）**，第三方/创作台 100% 守 `srcdoc` |

### 4.3 `D-16` 12 类用户自有资产一步直存清零清单（`113-6`）

全部 12 类用户自有资产统一改为**一步直存秒生效 ＋ 一键撤销 Toast**，清零 11 处 `window.confirm` 与全屏 `inert`：
① **判断规则**（发布后直接编辑/删除，免强制试跑，删 `client-keep.ts`）；② **技能**（轻量文件夹直导直编，兼容连字符/多行 YAML/软链，去签名/LLM 回放/先删 `preview_id`/工坊 CAS 反锁）；③ **提示词**（全开放覆写，删 `prompt-sections.ts` 正则锁）；④ **角色**（删三套 CAS，缺 1 工具不禁用整角色）；⑤ **项目指导**（去必填 `reason`）；⑥ **记忆**（去两步 `preview→apply` 与 7 下拉矩阵）；⑦ **项目与目录**（去建项强勾 `user_confirmed` 与裸 `confirm()`）；⑧ **模型与连接器**（去保存强联网探活、8 位密钥拦与 Key 死绑 `base_url.origin`）；⑨ **AI 首页**（删 90 行 `home-page-merge.ts` 合并框）；⑩ **皮肤与外观**（删 328 行 `appearance-sync.ts` 分布式事务，一点生效＋一键恢复默认）；⑪ **知识库/会话/工作记录**（直存直删免多步确认）；⑫ **插件管理**（删 8+ 红色警告框与连点 409）。

---

## 五、Zero Dead Code、门禁/CI 瘦身与 45 条黄金 E2E 账单

### 5.1 双仓生产死代码清零账单（`113-3` ～ `113-8` 随拆随清，关门归零）

- **Work `horizontal/agent-host/src/`**：整删 23+ 文件（`delegations*.ts`、`prologue-delegations.ts`、`prologue-work-delegation.ts`、`prologue-exact-permission.ts`、`announce-guard.ts`、`ending-review.ts`、`prologue-stop-guard.ts`、`prologue-git-recovery.ts`、`prologue-surface-review-words.ts`、`prologue-model-switch.ts`、`prologue-write-checks.ts`、`prologue-screening.ts`、`prologue-memory-authority.ts`、`prologue-work-waits.ts`、`prologue-work-jobs.ts`、`execution-plan.ts`、`review-permission-rules.ts`、`review-deadlines.ts`、`child-role-tools.ts`、`subagent-authority.ts`、`prologue-session-restore.ts`），`adapters/` 由 103 文件压减 ≥40%–50%。
- **Work `apps/local-host/src/`**：整删 30+ 碎片权限/限制文件（`assistant/` 下 14 份碎片委托/权限/二次追问文件，以及 `account-refresh-pages.ts`、`skill-portability.ts`、`prompt-sections.ts`、`plugin-consent-settings-entry.ts`、`automation-adoption-authority.ts`、`surface-position-offers.ts`、`surface-home-form-authority.ts`、`scene-rule-admission.ts`、`project-statement-process.ts`+worker、`authorization-{action-owners,delegations}.ts`、`task-grant-*.ts`、`mcp-background-authority.ts`、`plugin-project-reach-consent.ts`、`installed-plugin-prompts.ts`、`knowledge-dispatch.ts`、`project-review-commands.ts`、`connector-setup-intent.ts`；注：`home-package-admission.ts` 由 `109-3` 提前删除）。
- **Work `packages/*` + `horizontal/*` + `plugins/*`**：整删 `kernel/version-precondition.ts`、`plugin-runtime/project-database-{statements,sequences}.ts`、`plugin-sandbox/process-monitor.ts`、`storage/sqlite-owner-boundary.ts`、`plugin-studio/{checked-presentation,agent-studio-client-install}.ts`、`feed/browser/rule-keep.ts`、`issues/capture.ts`、`schedule/{runtime-reconcile,task-grants}.ts`；整删 4 个退役残余目录 `plugins/native/{alchemist,plugin-builder,shelf,text-stats}`。
- **Work `apps/workbench/src/` + `apps/desktop/`**：整删 22+ 死文件（`appearance-sync.ts`、`judgment-rules/client-keep.ts`、`task-grants-{area,page}.ts`、`settings-task-grants.ts`、`framed-area.ts`、`project-directory-chooser.ts`、`assistant-permissions.ts`、`review-permission.ts`、`terminal/client-guard.ts`、`home-page-merge.ts`、`plugin-frame/modal.ts`、`settings-memory-classes.ts`、`sync-consent.ts`、`sessions/poll.ts`、`kit/draft-revisions.ts`、`assistant-work-subtask.ts`、`settings-running.ts`、`account-{registration,event-stream,frame-cohort,billing-fields}.ts`）＋ 4 份冗余 Tauri Capability JSON。
- **Prologue `packages/sdk/` + Rust Crates（`113-7`）**：整删 11 份取证/墓碑/礼仪文件（`agent/core/input-handling.ts`、4 份 `node-storage-*`、4 份 `memory/core/*` 墓碑/对账、`node-recovery-purge-authority.ts`、`orchestration/core/checker-params.ts`），详见上游 `docs/slices/slimming-batch-113.md`。

### 5.2 门禁、CI、伪安全文档与测试瘦身计划（`113-2` / `113-7` / `113-8`）

1. **前置门禁与 CI 解绑（`113-2`，经用户确认精确 diff 后执行）**：
   - 删除 54 个纯内耗 `scripts/gates/*.mjs`（含 `browser-bundles`/`programs`/`fetch`/`graph`、`call-budget`、`giant-units`、`packed-statements`、`error-owners`、`version-declarations`、`initial-versions`、`plugin-styles`、`plugin-name-exceptions`、`action-contract-snapshot`、`dom-events`、`doc-citations`/`backlog-refs` 等；注：`dual-instance.mjs` 由 `109-3` 提前退役）与 135 份 `tooling/gates/*`（~2.35MB，含合并驱动）；因 `action-contract-snapshot.mjs` 删除，后续收官不再维护动作合同快照。
   - `scripts/check-health-gates.mjs` 重写为 **<30s 的极简 6 项真护栏**（密钥防泄、`native-checks`、`table-owners`、精简 `check-package-boundaries` + `project-sqlite-driver`、`test-import-splits`、精简 `translations`/`vendored-provenance`/`generate-plugin-registry --check` 与标准 Biome）；`doc-links`/`page-assets`/`first-screen`/`studio:replay` 降为按需工具。
   - 删除 `.github/workflows/visual-audit.yml`（**明确保留 `roadmap-board-sync.yml`、`release-macos.yml`、`ci.yml`、`full-suite.yml`**）；`ci.yml` PR 阻塞并发从 24 压至 7–9 Runner；删除 93 门禁自测 + 98 视觉/组件板 E2E。
2. **伪安全文档与测试终极革命（`113-8`）**：
   - 删除 38 份纯伪安全 `S-*.md`，其余整理映射到 Bucket C `C-01..C-12` 清晰索引；同步删净废弃错误码、孤儿 `zh`/`en`/`ja` 词条与 `tests/fixtures/ending-review.js`（77 处死引）。
   - 整删剩余 33 纯伪安全 + 22 专锁 D-xx 测试；改写/拆半 402 份混合/脆文案测试；将 196 个 12 域碎片权限测试收敛为 **10–15 个统一权限矩阵单测**；330 个非黄金 E2E 下沉为毫秒级单测/HTTP 测试；425 个 1–2 用例微文件并入 ~80 主测；`full-suite.yml` 从 60 分片压至 12–15 分片。
   - **重点补强真防线**：专项补强 `C-07`（按真实 OS PID 识别 Molis 自身窗 + 钥匙串/密码管理器/系统鉴权硬屏蔽 + 一键急停）回归测试，同步补齐 Prologue `B-17..B-22` 与 `J6-01`/`J6-02`/`J8-01`/`AH-25`/`ACC-02`/`DSK-16`/`pages /` 生产 P0 回归。
3. **保留并重构的 45 条黄金 E2E 主旅程（文件级 `before()` 复用 Chrome ＋ 零 `≥500ms` 硬 `sleep`）**：
   - **外壳/引导/多语/设置/账号（10）**：`project-arrival`、`workbench-language`、`settings-return-trips`、`onboarding-journey`、`immersive-workbench`、`appearance-settings`、`workbench-browser-targets`、`account-registration`、`account-cache-isolation`、`live-product-integration`。
   - **个人助理/输入/主线/子任务（5）**：`work-line-event-tab`、`assistant-send-intent`、`composer`、`assistant-subtasks`、`attention-journey`。
   - **Coding/Git/命令（4）**：`coding-question-card`、`git-edit-staging-reviews`、`coding-workbench`、`coding-commands`。
   - **插件生态/沙盒/创作台/恢复（7）**：`plugin-sample`、`cross-plugin-recovery`、`plugin-pages-isolation`、`security-invariants-package-install-sheet`（改 `D-02`）、`plugin-page-reviews`（去 `holdLayout`）、`plugin-page-workspaces`、`agent-studio`。
   - **内置业务插件每家 1 条（11）**：`workflows-handoff-ownership`、`schedule-isolated-page`、`knowledge-import-queue`、`form-actions`、`pages-actions`、`images-actions`、`todo`、`feed-source-menu-refresh`、`artifact-walkthrough`、`shelf-client-boundaries`、`home-pages-security`（改 `D-33` 留 `C-10`）。
   - **模型/会话/技能/记忆/连接器/统一权限（8）**：`sessions-workbench`（改 `D-17`）、`model-settings-plan-a`、`model-first-setup`（改 `D-30`）、`skill-authoring`（改 `D-16`）、`security-invariants-connection-card`（改 `D-27` 留 `C-02`）、`authorization-settings`（对齐统一权限页）、`connections-page`、`memory-settings-renewal`。

### 5.3 Backlog 关停与处置基线（5 条新增关停 ＋ 1 条 `#2366` 已关）

- **随 `113-1` 删除并登记 `docs/backlog-removed.md`（精确 5 条）**：`BL-128`（取消运行期跨动作注册硬拒，仅留构建期警告，`D-58` ③）、`BL-r7-counting-gates`（废止 3 组机械计数门禁，`D-59`）、`BL-golden-replay-gate-trust`（随决定 69 开发金样退役）、`BL-connection-card-image-key-check`（废止存图像密钥前强联网验真，`D-30`）、`BL-b16-hardcoded-appearance-check`（外观规范前移设计 Skill，不做运行期硬拦，`D-33`）。*（注：`BL-b05-gate-residues` 已在 PR `#2366` 完成清理并登记墓碑，不再重复操作。）*
- **随 `113-5` 修复销号（3 条）**：`BL-sandbox-schema-required`、`BL-plugin-id-length-limit`、`BL-245`。
- **按决定 70 重定界保留（4 条）**：`BL-state-machine-migration`（`D-07` 按需自愿）、`BL-goal-evidence-limits`（`D-35` 简化）、`BL-acceptance-first-slice-limits`（`D-42` 轻复核）、`BL-skill-scripts-sandbox`（`D-28` 真安全底线）。

---

## 六、第 `113` 批 8 子项执行拆解概览

详细交付、前置、并行与 Goal Prompt 见[第 113 批](../post-anticorruption-roadmap/reference/batches/113.md)，轨道与依赖见[轨道表](../post-anticorruption-roadmap/reference/tracks.md)及[依赖图](../post-anticorruption-roadmap/reference/dependencies.md#deps-2026-11-28-slimming)：

- **`113-1`（PR0，无前置立即可行）**：本总规范、决定 70、`batches/113.md`、51 份受影响既有 `batches/*.md`、5 条 BL 关停墓碑、双仓 `AGENTS.md` / 开发流程 / 三大 Skill / Studio 提示词防线前移、Issue `#1743` 与 `gh-pages` 需求图同步。
- **`113-2`（PR1，等 `109-1..3`、`113-1`，改门禁/CI 前用户确认精确 diff）**：形式主义门禁、冗余 CI 作业（保留 `roadmap-board-sync.yml`）与门禁自测前置解绑。
- **`113-3`（PR2，等 `113-2`）**：建成 `UnifiedPermissionService` 收口 22 套碎片权限 + 目录两层极简模型 + 全域审批/Git/Worktree/OAuth/MCP/终端/浏览器/Computer Use 松绑。
- **`113-4`（PR3，与 `113-3` 并行）**：`B-01..B-16`（含 `B-04` 5 开 `models.db`）+ `D-65` 内置分区表并入 `<partition>/molis-work.db` WAL + `D-64` 记忆 `<5ms`/观测去重/`n=1` + `D-67`/`D-68` 前端懒加载与预压缩。
- **`113-5`（PR4，等 `113-3`）**：`D-08` 六阶段重设计 + `D-02..07`/`D-09`/`D-33`/`D-58` ③ + 创作台轻量化 + `D-66` 官方内置同源轻渲染（第三方/创作台 100% 守 `srcdoc`）。
- **`113-6`（PR5，与 `113-5` 并行，等 `113-3`/`113-4`）**：20 插件/10 模块/19 横向/10 业务流/工作台/桌面全链路松绑（12 类自有资产 `D-16`、`D-01`/`D-11`/`D-13` B/`D-14..19`/`D-30`/`D-34`/`D-36..42`/`D-58` ①②④/`D-60` ②④/`D-61`/`D-63` `GATEWAY_TOOLS.direct`/`AH-25`），严守 `D-13` B 与 `D-40` B。
- **`113-7`（PR6，等 `113-2`，上游可提前并行）**：上游 `molis-prologue` 全 29 模块 + 双 Crates 松绑（`B-17..22`、`D-04`/`D-15`/`D-19`/`D-20`/`D-22`/`D-31`/`D-32`/`D-36`/`D-46..53`/`D-59`/`D-62..64`、窗口 A1/A3 且删 A4、12→1 权限门、11 整文件删除、CI 迁移 Ubuntu ∥ 缓存 Rust）及经用户确认具名提交后的唯一一次 `vendor/prologue-sdk/` 换包。
- **`113-8`（PR7，等 `113-3..7` 全合）**：全仓 Zero Dead Code 终极清零、胶水瘦身、38 伪安全 `S-*.md` 清理、482→45 黄金 E2E 革命与 `C-07` 补强，解锁 `110-1`。

---

## 验收标准

| 编号 | 对应子项 | 可验证标准 |
| :---: | :---: | :--- |
| **SLIM-01** | `113-1` | 决定 70、本规范、`batches/113.md`、51 份受影响既有批次、5 条 BL 墓碑、双仓 `AGENTS.md`/三大 Skill/Studio 提示词、Issue `#1743` 与 `gh-pages` 需求图（含修复 `build_data.py` 决定正则后无环 `layout()`）全部同步通过，且 `pnpm studio:replay` ＋ 隔离 `smoke` 与现行文档门禁全绿。 |
| **SLIM-02** | `113-2` | 经用户确认 diff 裁撤 54 废门禁、135 份门禁快照、`visual-audit.yml` 与门禁自测/视觉爬虫后，`pnpm health:check` 在 30 秒内通过极简 6 项真护栏，`ci.yml` PR 并发压至 7–9 Runner，`.github/workflows/roadmap-board-sync.yml` 保持正常同步。 |
| **SLIM-03** | `113-3` | 全栈所有域权限裁决 100% 经唯一 `UnifiedPermissionService.evaluate()` 出入，底层锁死 `C-01..C-12` 地板与 `Global ∩ Project ∩ Session` 只收窄不扩权；放宽权限即时生效且零杀在途 Run，撤权同步失效并即时阻断后续写盘（`C-09`），全仓零平行 `*-authority.ts`。 |
| **SLIM-04** | `113-3` | 目录两层极简模型（OS 授权默认可读 + 项目每目录独立只读/可读写）及 `D-20` ～ `D-27`/`D-29`/`D-35`/`D-44`/`D-60` ①③/`J6-01`/`J6-02`/`J8-01`/`J8-02`/`J8-09` 全部行为畅通：人类 UI 点 Git/终端/回退免批直行，pre-commit 失败零锁仓，OAuth 后聊天续话零 `commit_held`，后台满 5 任务改排队不拒单。 |
| **SLIM-05** | `113-4` | 内置分区插件表并入 `<partition>/molis-work.db` 并启用 `WAL + NORMAL`（`table-owners` 全绿，第三方沙箱保留独立库隔离）；`B-01` ～ `B-16`（含 `B-04` `host-complete-text` 单次开 `models.db`）与 `D-64` 独占记忆 `<5ms`、观测去重及日常裁判 `n=1` 实测达标。 |
| **SLIM-06** | `113-4` | 前端首屏仅渲染当前可见表面、隐藏插件按需懒加载、移除对所有 iframe 无条件注入 404 KiB `/desktop/pty-client.js`、构建期 `esbuild`/gzip/brotli 预压缩与指纹资源 `immutable` 强缓存及 `<80KB` 外壳核心词包落地生效。 |
| **SLIM-07** | `113-5` | 插件运行期 SQLite `"3.51.3"`/120 Opcode/60s CPU/3s SQL/stderr 强杀与审美/花括号拒存彻底清零；语言包放行 `"Don't save"`/`"Q&A"`（渲染层 `escapeHtml` 守 XSS）；减权升级与隔离态原地自救/导出畅通；状态机按需自愿申报；创作台去 `3N+2` Seatbelt、三语全等与双遍 Chrome 9 图锁发布并修通 `BL-245`/`BL-sandbox-schema-required`/`BL-plugin-id-length-limit`，`BL-128` 仅留构建期警告。 |
| **SLIM-08** | `113-5` | 随宿主同源签名的官方内置核心表面切至轻量同源渲染（`D-66`），陌生第三方签名包与插件创作台生成包 100% 维持 `srcdoc` iframe 沙箱与 OS 进程沙箱（`C-10`），隔离拒绝测试全绿。 |
| **SLIM-09** | `113-6` | 跨场景 12 类用户自有资产（`D-16`）全部实现一步直存秒生效＋撤销 Toast；11 处 `window.confirm` 与全屏 `inert` 归零；10+ 处付费 LLM 后快照弃果、20 插件高频缺陷（`pages` `/` 偷删字、`feed` 永久墓碑、`quota.ts:5` 硬断言、`risk` 仅搜 `goal`、`diff` 拒同项双目录等）、`ACC-01`/`02`、`DSK-16`/`20`、`AH-25`（跨协议切模型 + `prompt_cache`）、`D-11` CAS 去重与 Shelf `copy_out`、`D-19` 手贴内网 URL 与去 `dns.google` 卡顿、`D-58` ①②④、`D-60` ②④、`D-61` 与 `D-63` `GATEWAY_TOOLS.direct` 全部验证通过。 |
| **SLIM-10** | `113-6` | 严守 5 项用户保留边界中的产品交互约定：`D-13` B（个人助理默认盲＋设置一键总开关读全部个人项目摘要、修复 `AST-29` 历史抹除、读正文仍按次弹窗询问）与 `D-40` B（**完整保留首次启动多步向导与全屏更新确认页本体**，并交付新建项目就地秒建＋空闲 `⌘Q` 免弹＋轻量菜单栏托盘状态速览）。 |
| **SLIM-11** | `113-7` | 上游 `molis-prologue` 完成全 29 模块＋双 Rust Crates 松绑（含 `B-17` ～ `B-22`、`D-04`/`D-15`/`D-19`/`D-20`/`D-22`/`D-31`/`D-32`/`D-36`/`D-46` ～ `D-53`/`D-59`/`D-62` ～ `D-64`、窗口 A1/A3、删除 A4 过激熔断、12→1 权限门与 11 整文件删除），经用户确认上游具名提交后在 Molis Work 完成唯一一次 `vendor/prologue-sdk/` 换包（`91-2` 零重复换包），补齐 `B-17` ～ `B-22` 回归并完成 Prologue CI 瘦身。 |
| **SLIM-12** | `113-8` | Zero Dead Code 全仓清零终验通过（无废弃权限/限制死文件、4 个退役插件残余目录与 `ending-review.js` 死引归零、`agent-host/src/adapters/` 压减 ≥40%、38 份伪安全 `S-*.md` 清理、废弃错误码与三语死键归零）；482 E2E 收敛为 45 条复用 Chrome 且零 `≥500ms` `sleep` 的黄金 E2E，196 碎片权限测试收敛为 10–15 统一矩阵单测；全部 12 条 Bucket C 硬安全底线测试（含重点补强后的 `C-07` 真实 PID/钥匙串/急停回归）与 `full-suite` 全绿，正式解锁 `110-1`。 |
