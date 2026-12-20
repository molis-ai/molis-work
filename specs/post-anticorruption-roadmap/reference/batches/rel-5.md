# REL-5 · M1 发行与第二台 Mac 验收

[执行目录](../../spec.md#release-batch) · [发行批总则](../release-batch.md#release-batch) · [上一批 REL-4](rel-4.md) · [执行规则](../execution-rules.md)

<a id="rel-5"></a>

**交付进度**　交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见[收尾规则](../batch-runbook.md#delivery-status)），不手改[交付状态表](../delivery-status.json)，合入 `main` 后自动同步三个视图。

## 给人讲清楚

这是第一个真正走出开发机、发给外部用户的正式版本 **M1（对齐 `POLICY.md` 首个对外版本 `1.0.0`）**，排在**第 [`90`](90.md) 批非服务端全路线收官、全仓数据库 Clean v1 `version: 1` 一次封板之后**发出——这样整个阶段 1～4 开发全程都能轻装上阵不背历史兼容迁移包袱，M1 一亮相等同功能完整、底座干净的 `1.0.0` 起跑线。

这一批把 [REL-1](rel-1.md)～[REL-4](rel-4.md) 备齐的 `.dmg` 安装包拿到**一台没装过 Xcode／Node 开发环境的干净第二台 Apple Silicon（`arm64`）Mac** 上从零真机走通：双击打开零拦截、随包精简原生工具（`molis-material`、`120-2` Swift 语音听写 helper 等，零 626 MB 语音包下载）首次自检通过、中英日三语欢迎引导（含 `D-40` B 首跑向导与全屏应用更新确认页）与快审外部连接可用、**[`120-2`](120.md#batch-120-item-2) 离线语音听写公证后麦克风/语音识别权限与端到端转写删除录音正常（[决定 84](../decisions.md#decision-84) R-19）**、`119-6`（原 `75-B`）系统服务送入正常、`REL-3` 本机脱敏日志轮转／崩溃恢复／透明预览诊断包导出完好、`REL-4` 轻量 SQLite 热备＋APFS `clonefile` 快照校验与桌面版一键退回上一版顺畅、`REL-4-D` 自动更新能从旧包更新到新包并可退回（[决定 82](../decisions.md#decision-82) ②）；随后经你当次最终确认在 `package.json` 与 Tauri `tauri.conf.json`/`Cargo.toml` 切 `1.0.0` 正式版本号（`tooling/versions.json` 与重型休眠升级连续性引擎已在 `113` 拆除），并在 `docs/system/CONTRACT-CHANGES.md` 正式登记 M1 `1.0.0` 发布与云同步协议基线。

## 交付与前置

- **阶段／类型**：发行；产品线（发布收官与 M1 `1.0.0` 首发）
- **需求来源**：[C 端就绪 M1][CEND]、[版本与发布策略][POL]、[决定 70](../decisions.md#decision-70)（`D-40` B、`D-55`、`D-57`、`C-12`）
- **前置／待决**：开工与最终切版本号／打 tag／发布由用户当次明确发令；前置等**第 [`90`](90.md) 批非服务端全路线（`01～129` 和 [`132`](132.md)）收官与 Clean v1 封板**（含 [`44B`](44b.md)/[`44C`](44c.md)、[`57`](57.md)、[`91`](91.md)/[`91B`](91b.md)、[`104`](104.md)/[`105`](105.md)、[`106`～`111`](111.md)、[`112`](112.md) 与 [`113`](113.md) 全部合入）及 [REL-1](rel-1.md)～[REL-4](rel-4.md) 就绪（原待决第 18 项已于 `REL-1` 与[决定 70](../decisions.md#decision-70) `D-55` 拍板快慢分流解绑 39 家重审 OAuth，`arm64` 单架构已于 `REL-2` 拍板）
- **可并行项**：无（M1 对外首发总闸）
- **UI 要求**：复用已确认交互（`zh`/`en`/`ja` 三语覆盖）；真机验收中若出现新界面差异先定样
- **粒度**（[决定 86](../decisions.md#decision-86)）：**1 个 M1 `1.0.0` 发版与立标 PR**（Mode C；若第二台 Mac 真机演练发现功能／打包缺陷，先按单包主人拆 `fix/rel-5-<pkg>` 小修复 PR 合入，绝不把跨模块修 bug 塞进发版立标 PR；改 `package.json`/`tauri.conf.json`/`Cargo.toml` 产品版本号、打 `v1.0.0` tag 与触发 `release-macos.yml` 均严格先经用户当次确认）。
- **Decision 86 预评估摘要**（[决定 86](../decisions.md#decision-86)）：单闸收口 `REL-5-1`（Mode C / T2 + 第二台干净 `arm64` Mac 真机实测；独占版本锁定与 `docs/releases/{v1.0.0,CHANGELOG}.md`、`docs/system/CONTRACT-CHANGES.md`；任何真机缺陷先拆 `fix/rel-5-<pkg>` Mode S 小 PR 解决）。**开工前仍须基于当时 `origin/main` 实查执行 Step-0 批前拆解与模式评估。**

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="rel-5-item-1"></a>`REL-5-1` · 无开发环境第二台 Apple Silicon Mac 全套真机验收与 M1（`1.0.0`）正式发行立标 | ① **干净第二台 `arm64` Mac 端到端真机实测**：验证 `.p8` 公证 `.dmg` 双击零拦截安装、首次启动原生组件自检（`molis-material` 含日文 OCR、`120-2` Swift 语音听写 helper、`Computer Helper.app`、内嵌 Node、`node-pty`，零 `jelly-whisper`／626 MB 下载）、**`120-2` 公证环境下麦克风/语音识别系统授权提示与中英日离线听写（转写完即删临时录音，[决定 84](../decisions.md#decision-84) R-19）**、`zh`/`en`/`ja` 三语首跑向导与全屏应用更新确认页（`D-40` B）、按[决定 70](../decisions.md#decision-70)（`D-01`）、[决定 76](../decisions.md#decision-76) ⑪ 与[决定 79](../decisions.md#decision-79) `A4` 新建项目默认常用预设卡片（推荐 `Pages + Todo + Jelly`，支持自定义或选空白）、全插件统一无签名／无版本安装与同 UUID 卸载重装保留永久权限、按 `D-55` 解绑 39 家慢审 OAuth 后的 `REL-1` 快审／免审核心外部服务登录（GitHub App／Linear／Notion／飞书＋IMAP／CalDAV／Google Drive `drive.file`）、`119-6`（原 `75-B`）macOS 服务菜单／快捷指令安全送入、`REL-3` 脱敏日志轮转／崩溃恢复／温和本地闪退反馈条／透明预览诊断包导出，以及 `REL-4-B` 轻量 SQLite 热备＋APFS `clonefile` 快照校验与桌面二进制一键退回上一版，[`REL-4-C`](rel-4.md#rel-4-item-3) 结构变更步骤空清单对 Clean v1 库零改动，[`REL-4-D`](rel-4.md#rel-4-item-4) 自动更新用发行档预发布包演练一次「旧包 → 新包 → 退回」且运行中任务不被打断（[决定 82](../decisions.md#decision-82) ②③）；② **发行档完整性与 `1.0.0` 正式立标**：经用户确认将产品发布版本号（`package.json`、`apps/desktop/src-tauri/tauri.conf.json`、`Cargo.toml`；`tooling/versions.json` 已随 `113-2` 退役）切至 `1.0.0` 并过 `profile.mjs --profile release --check`，生成 `docs/releases/v1.0.0.md` 与 `CHANGELOG.md`，在外发同时于 `docs/system/CONTRACT-CHANGES.md` 正式登记 M1 `1.0.0` 发行与云同步协议兼容基线（版本号、日期、提交与摘要） | 共用本批前置 |

<a id="review-2026-11-25"></a>

## 11-25 路线优化拍板（[决定 66](../decisions.md#decision-66)、[决定 70](../decisions.md#decision-70)、[`112`](112.md)、[`113`](113.md)、`POLICY.md`）

- **排在第 `90` 批本期全部本地交付 Clean v1 封板之后发出，保阶段 3～4 全程零历史迁移包袱（2026-11-25／11-28 拍板）**：明确 M1 置于 `90` 收官之后（前置含 [`113`](113.md)），避免提前发 M1 导致阶段 3～4 开发被迫背负双版本兼容与迁移链。
- **对齐 `1.0.0` 首个对外版本号 ＋ 无开发环境干净 Apple Silicon 真机验收（2026-11-25／11-28 拍板）**：同步对齐[决定 70](../decisions.md#decision-70) `D-01` / [决定 76](../decisions.md#decision-76) ⑪ / [决定 79](../decisions.md#decision-79) `A4`（新建项目默认常用预设卡片 `Pages + Todo + Jelly`，可自定义或选空白）、`D-40` B（首跑向导与全屏应用更新确认页）、`D-55`（M1 解绑 39 家重审 OAuth，先带免审／快审核心服务首发，重审服务云端滚动上架）、`D-57`（轻量 SQLite 热备＋APFS `clonefile` 快照，不再维护已拆除的重型升级连续性引擎或 `tooling/versions.json`）及 **`SLIM-19`（`BLIND-01..28`）**（真机核验**登录后离线/令牌过期不锁死本机 SQLite、只暂停同步**［`BLIND-10`］、Desktop 落盘日志/代理 CA/缩放与窗口记忆/单实例锁/`mailto:`/Dock 恢复与全屏关窗/原生选择器［`BLIND-01..07`］、以及生产包零 `/__ui/catalog` 体积冗余与 `evaluation` 按需懒挂载［`BLIND-26`/`27`］）。

<a id="goal-prompt"></a>

## Goal Prompt

把下面整段复制给执行这一批的会话。

```text
你在 Molis Work 仓库里推进发行批 REL-5「M1 发行与第二台 Mac 验收」。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估：若第二台干净 arm64 Mac 真机演练发现功能或打包缺陷，先按单包主人拆 `fix/rel-5-<pkg>` 小修复 PR（Mode S）合入 main，绝不把跨模块修 bug 塞进发版立标 PR；待阻塞缺陷清零后合入 1 个干净的 `1.0.0` 发版准备与立标 PR（Mode C），并在任何修改产品版本号（package.json / tauri.conf.json / Cargo.toml）、打 git tag、改 CI 工作流或触发正式签名公证发布动作之前，严格停下先向我本人请示确认。交付、前置和边界以本批文件 specs/post-anticorruption-roadmap/reference/batches/rel-5.md 为准；它和这段对不上时以它为准，并顺手改正这段。

原需求（行为与验收以它们为准）：specs/archive/repository-anti-corruption/c-end-readiness.md；docs/system/CONTRACT-CHANGES.md；docs/releases/POLICY.md；docs/releases/CHECKLIST.md

本批交付：
1. `REL-5-1` 无开发环境干净第二台 Apple Silicon（arm64）Mac 全套真机验收与 M1（1.0.0）正式发行立标（#rel-5-item-1）：前置必须已满足第 90 批 01～129 和 132 非服务端全线收官（含 113）与 Clean v1 封板以及 REL-1～REL-4；在无 Xcode/Node 开发环境的第二台 arm64 Mac 实测公证安装、瘦身随包组件自检（molis-material、120-2 Swift 语音 helper 等，零 626MB 语音包）、120-2 公证后离线语音听写与权限提示（决定 84 R-19）、zh/en/ja 三语首跑向导与全屏更新确认页（D-40 B）、决定 70 D-01 / 决定 76 ⑪ / 决定 79 A4 新建项目默认预设卡片（Pages+Todo+Jelly，可自定义或空白）、全插件统一无签名无版本安装与同 UUID 卸载重装保留永久权限、决定 70 D-55 解绑 39 家重审后的快审／免审核心连接登录（GitHub App／Linear／Notion／飞书＋IMAP／CalDAV／Google Drive drive.file）、119-6（原 75-B）系统入口、REL-3 脱敏日志轮转／崩溃恢复／温和本地闪退反馈条／透明预览诊断包、REL-4-B 轻量 SQLite 热备＋APFS clonefile 快照校验与桌面二进制回到上一版、REL-4-C 结构变更步骤空清单零改动、REL-4-D 自动更新（预发布包演练旧包→新包→退回，运行中任务不被打断）；经我确认在 package.json / tauri.conf.json / Cargo.toml 切 1.0.0 产品版本号、过 profile.mjs --profile release --check 并在 docs/system/CONTRACT-CHANGES.md 登记 M1 1.0.0 发行与云同步协议基线（不再维护已删的 tooling/versions.json 或重型升级连续性引擎）。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

[CEND]: ../../../archive/repository-anti-corruption/c-end-readiness.md
[POL]: ../../../../docs/releases/POLICY.md
