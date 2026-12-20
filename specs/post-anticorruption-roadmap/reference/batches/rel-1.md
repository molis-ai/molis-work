# REL-1 · 外部资格与凭据

[执行目录](../../spec.md#release-batch) · [发行批总则](../release-batch.md#release-batch) · [下一批 REL-2](rel-2.md) · [执行规则](../execution-rules.md)

<a id="rel-1"></a>

**交付进度**　交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见[收尾规则](../batch-runbook.md#delivery-status)），不手改[交付状态表](../delivery-status.json)，合入 `main` 后自动同步三个视图。

## 给人讲清楚

对外把安装包发给别人的 Mac 使用之前，有一批必须去苹果和外部平台后台办手续、等审核的事。这一批按**「快慢分流、绝不让长周期审核卡死 M1 首发」**的原则排清先后，工程能起草的材料（官网隐私政策、服务条款、审核说明）先备齐，办好的凭据只填进 [26-9](26.md#batch-26-item-9) 收拢的发行配置引用位置（GitHub Secrets、Cloudflare Worker `OAUTH_APP_*`），不改业务代码：

1. **M1 首发必过硬门槛（几天内可就绪，对齐[决定 70](../decisions.md#decision-70) `D-55`）**：有效的 Apple Developer 证书 ＋ **App Store Connect API 密钥（`.p8`，不绑个人密码）**公证凭据；公司官网产品页、写明「OAuth 数据只存本机、不经云端落库」的隐私政策与服务条款；**M1 与 39 家慢审核 OAuth 解绑，先带免审／快审核心外部服务**（**细粒度 GitHub App**［供 Feed 通知与 `115-9`（原 `67-1A`） Coding 推分支／开 PR／回评论共用，用户可只勾指定仓库，避免一刀切索取全部私有库写权限］、Linear、Notion、飞书自建应用，以及 **IMAP／CalDAV 与 Google Drive `drive.file` 窄权限**）；以及自研 `@prologue/sdk` 随安装包再分发的内部授权落档。
2. **后台并行推进、不阻塞 M1 发包的长周期审核（滚动上架）**：Google Gmail／Drive 受限权限与 CASA 安全评估、Slack Marketplace 10 工作区上架审核、微软 Partner 发布者验证等耗时几周至数月的重审外部服务并行提交——M1 期间用户仍可通过 IMAP／CalDAV、MCP、自有密钥或局部文件选择接入，重审服务审过一家就在云端经纪 Worker 滚动启用一家，无需重发桌面安装包。

## 交付与前置

- **阶段／类型**：发行；产品线（发布、外部凭据与合规）
- **需求来源**：[C 端就绪 M1][CEND]、[服务接入 §8.1][ASC]、[产品建议 A1～5][P]
- **前置／待决**：开工由用户定（[发行批总则](../release-batch.md#release-batch)），不等任何开发批，外部等待可随时先行启动；**2026-11-25 用户已拍板结清原待决第 18 项（M1 外部服务快慢分流）及公证 `.p8` API 密钥＋细粒度 GitHub App 选型**，仅剩发布法律主体名称与 Google CASA 付费意愿由用户在实际提审时定夺
- **可并行项**：与全部开发批及 [REL-2](rel-2.md)～[REL-4](rel-4.md) 互不等待（零代码外部筹备随时可开，Wave 0 即可推进）
- **UI 要求**：无新增界面（正式授权沿 `13`／`62-1B` 既有连接页与三语提示；`62-1B` 现为 [`124-2`](124.md#batch-124-item-2)）
- **粒度**（[决定 86](../decisions.md#decision-86)）：拆为 **2 个互不重叠的独立小 PR**——① **`REL-1-1..1-4`**（Mode S / Ops，零业务代码：仅改 `docs/releases/` 隐私/条款草稿与凭据准备清单）；② **`REL-1-5`**（Mode L，独立代码小 PR：仅拆公开 `@molis-ai/molis-work-plugin-sdk` 发布面并清零 31 处跨层引用，严禁与运营文档混打一个 PR）。
- **Decision 86 预评估摘要**（[决定 86](../decisions.md#decision-86)）：切片为 `REL-1-1..1-4`（Mode S / Ops，零代码、`docs/releases/` 独占，Wave 0 立即可开）∥ `REL-1-5`（Mode L / T0→T1，对外发布公开 SDK 前独立小 PR，独占 `packages/plugin-sdk` 与新仓内私有共享包，避开 `113`/活跃插件 Hub 改动）。**开工前仍须基于当时 `origin/main` 实查执行 Step-0 批前拆解与模式评估。**

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="rel-1-item-1"></a>`REL-1-1` · Apple Developer 签名证书与 `.p8` 公证 API 密钥 | 核有效 Apple Developer 会员与 Team ID，导出 `Developer ID Application` `.p12` 证书，生成 **App Store Connect API 密钥（`.p8` + Key ID + Issuer ID，替代个人 Apple ID 专用密码）**，填入 `26-9` 发行配置引用的 GitHub Secrets（原 `26-1` 外部部分）；**[决定 84](../decisions.md#decision-84)（R-19）**：同项一并备齐 [`REL-4-D`](rel-4.md#rel-4-item-4) 自动更新源 URL 与 Tauri 更新器签名密钥（`TAURI_SIGNING_PRIVATE_KEY`／公钥）配置接缝，以及 [`120-2`](120.md#batch-120-item-2) Swift 语音 helper 的 Hardened Runtime 权限清单（`com.apple.security.device.audio-input`）与 `Info.plist` 声明清单（`NSMicrophoneUsageDescription` / `NSSpeechRecognitionUsageDescription`），避免 `REL-2`/`REL-4-D` 重开凭据流程 | 用户本人办理 |
| <a id="rel-1-item-2"></a>`REL-1-2` · 公开产品页、OAuth 隐私政策、服务条款与域名验证 | 工程起草写明「本机优先存储、令牌经 `auth.molis.ai` 中转不落库、Google Limited Use 与数据删除方式」的应用隐私政策与服务条款；用户定法律主体并发布至 `molis.ai`，完成域名 DNS 验证 | 法律主体由用户定 |
| <a id="rel-1-item-3"></a>`REL-1-3` · 正式外部连接应用（快慢分流，长审不卡 M1） | **按[决定 70](../decisions.md#decision-70)（`D-55`）M1 与 39 家重审 OAuth 解绑——M1 首发快审／免审核心组**：配置**细粒度 GitHub App**（按仓库最小权限同时满足 Feed 通知与 `115-9`（原 `67-1A`） Coding 推送／PR／评论，替代宽泛 OAuth `repo`）、Linear、Notion、飞书自建应用，以及 **IMAP／CalDAV 与 Google Drive `drive.file` 窄权限**，部署最新 `molis-oauth` Worker 并填入 `OAUTH_APP_*`。**并行重审滚动上架组（不阻塞 `REL-5` 发包）**：Google Calendar／Gmail／Drive 受限权限（CASA 评估）、Microsoft 发布者验证、Slack Marketplace、Figma 等 39 家慢审服务按服务独立推进，审过一家即在云端经纪滚动启用一家 | `REL-1-2`；各服务仅挡自身正式托管一键登录，不挡 M1 安装包与 IMAP／CalDAV／MCP／自有凭据路径 |
| <a id="rel-1-item-4"></a>`REL-1-4` · 自研 `@prologue/sdk` 随安装包再分发内部授权落档 | 作为 `molis-ai` 自家双仓组件，由用户确认并在发布档案中留存 `@prologue/sdk` 随桌面安装包再分发的明确许可记录（结清 `c-end-readiness.md` §6 第 1 条） | 用户本人确认落档 |
| <a id="rel-1-item-5"></a>`REL-1-5` · 对外公开 `@molis-ai/molis-work-plugin-sdk` 发布面净身拆分（2026-12-02 逐模块审计拍板 `SDK-06`） | 在正式对外发布第三方插件作者 SDK 前，将目前寄生在 `packages/plugin-sdk` 中的仓内产品共享工具（助理/Coding `action-cards`、首页草稿 `home-page`、角色模板 `role-template`、蓝图 `blueprints`、问卷规则 `question-*`、`prompt-commands`、Coding 聊天条等内部 UI 部件）抽离至仓内私有共享包，使公开 `plugin-sdk` 仅保留外部插件作者 API 并清零 31 处跨层 `contracts/services/*` 与 `modules/*` 引用 | 对外发布公开作者 SDK 前（不阻塞 113 与内部开发） |

<a id="rel-1-audit"></a>

## 核账与 2026-11-25 架构／策略校准

- **随包原生组件清单校准（对齐 [`44B`](44b.md)、[`112-1`](112.md#batch-112-item-1) 与 [`119-6`](119.md#batch-119-item-6)（原 `75-B`））**：
  - `better_sqlite3.node` 已随 `44B` 删除旧 Alchemist 彻底清零；
  - **`jelly-whisper` 音视频转写二进制及 626 MB WhisperKit 模型已随 `112-1` 彻底删除**，原 `jelly-material` 已更名为 **`molis-material`**（含日文 `ja-JP` OCR）；
  - 因此正式需要 Developer ID 签名与公证核验的随包原生组件精确收敛为：Tauri 主程序、内嵌 Node 24.15.x（去掉 `get-task-allow`）、`node-pty`（`pty.node` + `spawn-helper`，裁去非目标架构）、原生图文提取工具 **`molis-material`**、**[`120-2`](120.md#batch-120-item-2) Swift 语音听写 helper**、`Molis Work Computer Helper.app`（按完整 bundle 签），并在 `Info.plist`／entitlements 中同步涵盖 Apple Events 说明、`com.apple.security.device.audio-input` 与麦克风/语音识别说明（`NSMicrophoneUsageDescription` / `NSSpeechRecognitionUsageDescription`）及 **`119-6`（原 `75-B`）macOS `NSServices` 服务菜单与 `App Intents` 快捷指令**声明（[决定 84](../decisions.md#decision-84) R-19）。
- **2026-11-25 用户已拍板决定（结清原待决第 18 项核心方向）**：
  1. **M1 外部服务快慢分流（[决定 70](../decisions.md#decision-70) `D-55` 细化）**：M1 首发与 39 家慢审核 OAuth 解绑，只要求苹果签名公证、官网隐私条款及免审／快审核心服务（细粒度 GitHub App、Linear、Notion、飞书自建应用＋IMAP／CalDAV、Google Drive `drive.file`）就绪；Google CASA 年审、Slack 10 周审核等长周期重审服务并行推进、审过即在云端经纪滚动解锁，绝不卡住 `REL-5` 首发。
  2. **公证与 GitHub 凭据升级**：苹果公证统一优先采用 **App Store Connect API 密钥（`.p8`）**；GitHub 统一采用**细粒度 GitHub App**（用户可按仓库勾选授权，兼顾 `115-9`（原 `67-1A`） Coding PR 闭环与最小权限安全）。

<a id="goal-prompt"></a>

## Goal Prompt

把下面整段复制给执行这一批的会话。

```text
你在 Molis Work 仓库里推进发行批 REL-1「外部资格与凭据」。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估：按决定 86 将 `REL-1-1..1-4`（Mode S / Ops 零代码文档与凭据准备小 PR）与 `REL-1-5`（Mode L 公开 SDK 净身拆分独立代码小 PR）严格分开提交，绝不把文档与核心包拆分捆成大 PR。交付、前置、可并行项和界面要求以本批文件 specs/post-anticorruption-roadmap/reference/batches/rel-1.md 为准；它和这段对不上时以它为准，并顺手改正这段。完成程度按每项交付写的来，不停在方案、原型或几个样例，也不自行降级。

发行批：我没明确说这一批开工之前，只做只读核查、文档起草和准备步骤（手册「发行批」）。发行用的配置只改 26-9 收拢的那一份发行配置，不在业务代码里另写；要改 CI 工作流、动凭据或真实账号，先问我。

原需求（行为与验收以它们为准）：specs/archive/repository-anti-corruption/c-end-readiness.md；specs/assistant-service-connections/spec.md；docs/product-operations/产品优化建议.md

本批交付：
1. `REL-1-1` Apple Developer 签名证书、App Store Connect `.p8` API 公证密钥、REL-4-D 自动更新源/Tauri 更新器签名密钥与 120-2 Swift 语音 helper entitlements 清单准备指引及配置接缝（#rel-1-item-1，决定 84）
2. `REL-1-2` 公开产品页、覆盖 OAuth 本机存储与 Limited Use 的隐私政策与服务条款起草（#rel-1-item-2）
3. `REL-1-3` 按决定 70（D-55）快慢分流正式连接应用准备：M1 与 39 家重审 OAuth 解绑，先带细粒度 GitHub App（兼顾 Feed 与 115-9［原 67-1A］Coding PR）、Linear、Notion、飞书自建应用＋IMAP／CalDAV、Google Drive `drive.file` 等免审／快审核心服务进 M1，Google CASA／Slack 等慢审项滚动上架不卡发包（#rel-1-item-3）
4. `REL-1-4` 自研 `@prologue/sdk` 随安装包再分发许可记录落档（#rel-1-item-4）
5. `REL-1-5` 对外公开 `@molis-ai/molis-work-plugin-sdk` 发布面净身拆分：将寄生在公开 SDK 中的仓内产品共享工具（助理/Coding 卡片、角色模板、蓝图、首页草稿、问卷规则、Coding UI 条等）抽离至仓内私有共享包，清零 31 处跨层 `contracts/services/*` 与 `modules/*` 引用（2026-12-02 审计 SDK-06）（#rel-1-item-5）

本批硬边界：
- 随包原生签名盘点严格对齐 44B、112-1、119-6［原 75-B］与 120-2（不含已删 better_sqlite3.node 与 jelly-whisper，仅含 Node、node-pty、molis-material、120-2 Swift 语音 helper、Computer Helper.app 及 audio-input/麦克风语音识别与 NSServices／App Intents 声明）。
- 要我本人办的账号、法律主体与凭据填入，按清单一次性清晰列出，绝不替我登录账号或读取钥匙串／证书私钥。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

[ASC]: ../../../assistant-service-connections/spec.md
[CEND]: ../../../archive/repository-anti-corruption/c-end-readiness.md
[P]: ../../../../docs/product-operations/产品优化建议.md
[UPG]: ../../../archive/upgrade-continuity/spec.md

> **转正尾项（2026-12-19，`3C #29` / 决定 107）**：原 [desktop-startup](../../../archive/desktop-startup/spec.md) 的「三秒内可操作」（打开应用到登录页可交互或已登录主界面可交互 `< 3s`）性能目标转入发布验收基线（原孤立冷启实测 `13.5–14.3s`）。
