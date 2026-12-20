# REL-2 · 发行物：签名、公证与随包组件

[执行目录](../../spec.md#release-batch) · [发行批总则](../release-batch.md#release-batch) · [上一批 REL-1](rel-1.md) · [下一批 REL-3](rel-3.md) · [执行规则](../execution-rules.md)

<a id="rel-2"></a>

**交付进度**　交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见[收尾规则](../batch-runbook.md#delivery-status)），不手改[交付状态表](../delivery-status.json)，合入 `main` 后自动同步三个视图。

## 给人讲清楚

把能直接装到别人 **Apple Silicon（M 系列芯片，`arm64`）Mac** 上的轻量正式安装包打出来（M1 聚焦只发 `arm64`，砍掉老款 Intel `x64` 构建与双份公证负担；加上 `112-1` 已砍除 626 MB 语音包，安装包体积大幅瘦身）：

1. **逐件签名与 `.p8` 正式公证盖章（`REL-2-1`）**：修复现役 `release-macos.yml` 只认 `apple-id` 密码的限制，接通你在 `REL-1` 拍板的 **App Store Connect API 密钥（`.p8`）**公证分支；对主程序、内嵌 Node（剥除 `get-task-allow`）、`node-pty`、更名后的图文工具 **`molis-material`**（含日文 OCR）、**[`120-2`](120.md#batch-120-item-2) Swift 语音听写 helper** 及整包 `Computer Helper.app` 逐件重签、公证钉票据并过 Gatekeeper 核验，补齐 `com.apple.security.device.audio-input` 权限、`Info.plist` 麦克风/语音识别说明及 `119-6`（原 `75-B`）macOS 服务菜单与快捷指令声明（[决定 84](../decisions.md#decision-84) R-19）。
2. **随包组件首次启动自检与坏件恢复（`REL-2-2`）**：复用已定样界面，首次打开检查随包原生工具完整可用，损坏时就地恢复。
3. **开源商用字体与日文字体栈随包分发核对（`REL-2-3`）**：按[决定 70](../decisions.md#decision-70)（`113-5`）彻底取消随包官方包的发布者密钥签名（插件签名属于未来插件市场独立服务，应用运行期与安装期零插件签名逻辑）；本项仅保留内置 SIL OFL 字体（`Inter Variable` + `Noto Sans SC 400/500/600`）许可随附与零新增字节 `:lang(ja)` 系统日文字体栈合规分发核对。

## 交付与前置

- **阶段／类型**：发行；产品线（发布）；系统能力
- **需求来源**：[C 端就绪 M1][CEND]、[产品建议 A1～5／H14][P]
- **前置／待决**：开工由用户定；按[决定 86](../decisions.md#decision-86) 拆为先后两段解除过早阻塞——① **`REL-2-PREP`**（早启动：仅等 `26-9`、[`112-1`](112.md#batch-112-item-1) 与 [`113-8`](113.md#batch-113-item-8)，先行落 `tooling/release/profile.mjs`、`.github/workflows/release-macos.yml` 去 `x64`＋接 `.p8` 分支［改 CI 前先问用户］及 `REL-2-3` 字体核对）；② **`REL-2-FINAL`**（叠在 `REL-2-PREP` 上，等 [`111`](111.md)、[`119-6`](119.md#batch-119-item-6)［原 `75-B`］、[`120-2`](120.md#batch-120-item-2)［[决定 84](../decisions.md#decision-84) R-19］与 [`REL-1-1`](rel-1.md#rel-1-item-1) 正式凭据，完成 `tauri.macos.conf.json`/`Info.plist`/entitlements、逐件重签公证与 `REL-2-2` 首次自检；正式凭据未填入前可先用 `arm64` 开发档 `ad-hoc` 走通）。
- **可并行项**：[REL-3](rel-3.md)（叶子 `host_log.rs`/`host-log.ts`）、[`REL-4-B`](rel-4.md#rel-4-item-2)（叶子 `rollback.rs`/`home-backup.ts`）——各特性叶子 `.rs`/Swift 文件可并发开发，凡改动 `apps/desktop/adapters/tauri/src/main.rs` 或 `apps/desktop/src-tauri/{Cargo.toml,tauri.conf.json,runtime-capabilities/default.json}` 的公共接线统一归入唯一桌面主线顺序排队（`127-4b → 65-0 → 120-2 → 125-3b → 119-6 → REL-2-FINAL → REL-4-D`）
- **UI 要求**：复用：安装与首次启动自检已定样（[docs/design/archive/runtime-and-recovery](../../../../docs/design/archive/runtime-and-recovery/README.md)（决定 70 豁免：原型仅作界面参考，不含已废 SemVer 与重型副本演练），用户 2026-11-04 五题选 A），三语文案对齐 `#2307`
- **粒度**（[决定 86](../decisions.md#decision-86) 取代原单 PR 写法）：拆为 **2 个清晰顺序小 PR（`REL-2-PREP` → `REL-2-FINAL`）**——绝不把 CI 工作流修改与 `120-2`/`119-6` 桌面签名打包、自检恢复捆成一个跨 TS＋Rust＋CI 的大 PR。
- **Decision 86 预评估摘要**（[决定 86](../decisions.md#decision-86)）：切片为 **`REL-2-PREP`**（Mode C / T1，早启动 post-`113-8`+`112-1`，独占 `tooling/release/profile.mjs`、`.github/workflows/release-macos.yml` 与 `REL-2-3` 字体核对）→ **`REL-2-FINAL`**（Mode C / T1+macOS 签名验，叠在 `REL-2-PREP` 后且等 `120-2`+`119-6`+`REL-1-1`，独占 `apps/desktop/src-tauri/tauri.macos.conf.json`、`Info.plist`/entitlements 与 `REL-2-2` 自检）；与 `REL-3-A`（`host_log.rs`）/`REL-4-B`（`rollback.rs`）文件隔离，`REL-4-D` 排在本批之后改 `Cargo.toml`/`tauri.conf.json`/`main.rs`。**开工前仍须基于当时 `origin/main` 实查执行 Step-0 批前拆解与模式评估。**

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="rel-2-prep"></a><a id="rel-2-item-3"></a>`REL-2-PREP` · 发行流水线去 `x64`/接 `.p8` 与 SIL OFL／三语字体随包核对（PR 1，早启动；含 `REL-2-1` 流水线部分与 `REL-2-3`） | ① **发行流水线聚焦 `arm64` 单架构与 `.p8` 公证接通**：移除 `release-macos.yml` 老旧 `macos-15-intel` `x64` 矩阵（动 CI 工作流前先经用户确认），在 `tooling/release/profile.mjs` 与 `.github/workflows/release-macos.yml` 补通 `notarization: "api-key"`（`.p8` + Key ID + Issuer ID）分支；② **`REL-2-3` 字体随包核对**：按[决定 70](../decisions.md#decision-70)（`113-5`）彻底删除官方包发布者密钥签名校验（`pack-bundled.mjs` 与 `publisherKeyRef` 已在 `113-5` 清零，插件签名留待未来插件市场独立服务），仅核实 F1 字体（`Inter Variable` + `Noto Sans SC 400/500/600` SIL OFL 许可文件随附）与 `#2307` `:lang(ja)` 零新增字节系统日文字体栈随包合规分发（从 `71-2` 拆出）。不碰 `apps/desktop/adapters/tauri/src/main.rs`、`Cargo.toml` 或 `tauri.conf.json` | `26-9`、[`112-1`](112.md#batch-112-item-1)、[`113-8`](113.md#batch-113-item-8) |
| <a id="rel-2-final"></a><a id="rel-2-item-1"></a><a id="rel-2-item-2"></a>`REL-2-FINAL` · `arm64` 逐件签名公证、桌面声明收口与瘦身原生组件首次自检恢复（PR 2，叠在 `REL-2-PREP` 后；含 `REL-2-1` 签名公证部分与 `REL-2-2`） | ① **`REL-2-1` 逐件重签与公证（原 `26-1`）**：对 Resources 内各 Mach-O 逐个重签（Node 24.15.x 剥除 `get-task-allow` 并配 JIT entitlements、`node-pty` 仅留 `arm64` `pty.node`+`spawn-helper`、**`molis-material`** 原生二进制、**[`120-2`](120.md#batch-120-item-2) Swift 语音听写 helper**、`Computer Helper.app` 按完整 `.app` bundle 签且 `--options runtime` 带安全时间戳；**不含已清零的 `better_sqlite3.node` 与 `112-1` 已删的 `jelly-whisper`**）；补齐 Apple Events 说明、**`com.apple.security.device.audio-input` entitlement 与 `NSMicrophoneUsageDescription` / `NSSpeechRecognitionUsageDescription`（[决定 84](../decisions.md#decision-84) R-19）**、`119-6`（原 `75-B`）`NSServices` 服务菜单与 `App Intents` 快捷指令 `Info.plist`/`tauri.macos.conf.json` 声明，跑通公证、`stapler` 钉票据、`spctl` 评估与 `/api/platform/shelf` 核验；② **`REL-2-2` 首次自检恢复（原 `26-3`）**：仅随包预置瘦身后的必需 `arm64` 原生组件（不含任何 626 MB 语音模型），首次启动自检完整性与可执行性，异常时按已定样就地引导恢复，开发机本地环境不受影响（在唯一桌面主线顺序排在 `119-6` 之后、`REL-4-D` 之前） | `REL-2-PREP`、`25-1`（已合入）、[`111`](111.md)、[`119-6`](119.md#batch-119-item-6)（原 `75-B`）、[`120-2`](120.md#batch-120-item-2)（[决定 84](../decisions.md#decision-84) R-19）、[`REL-1-1`](rel-1.md#rel-1-item-1)（正式凭据未填入前可用 `ad-hoc` 走通流程） |

<a id="review-2026-11-25"></a>

## 11-25 路线优化拍板（[决定 66](../decisions.md#decision-66)、[决定 70](../decisions.md#decision-70)、[`112-1`](112.md)、`#2307`）

- **M1 聚焦只发 Apple Silicon（`arm64`）并接通 `.p8` `api-key` 公证（2026-11-25 用户拍板）**：砍除老旧 Intel `x64` 构建与双份原生／公证维护成本；修复现役 `release-macos.yml` 第 56 行硬编码只认 `apple-id` 密码的缺陷。
- **对齐 `112-1` 安装包大瘦身与决定 70 零插件签名**：彻底剔除 `jelly-whisper` 与 626 MB 模型，仅签 `molis-material` 等精简原生 Mach-O 组件并覆盖 `119-6`（原 `75-B`）系统入口声明；`REL-2-3` 移除全部随包官方包发布者密钥签名逻辑，仅保留 SIL OFL 与 `:lang(ja)` 字体随包分发核对。

<a id="review-2026-12-09"></a>

## 12-09 补记（用户定）

- **账号环境随打包选**：打安装包时选定连哪套账号环境（正式或 dev），dev 账号的回调地址由配置生成，不再手写安装配置、手加回调地址（原 BL-app-account-environment，[墓碑](../../../../docs/backlog-removed.md)）。

<a id="goal-prompt"></a>

## Goal Prompt

把下面对应那一段复制给执行该 PR 的会话（按[决定 86](../decisions.md#decision-86) 拆为 `REL-2-PREP` → `REL-2-FINAL` 两个顺序小 PR）。

### `REL-2-PREP`（PR 1，早启动：发行流水线去 `x64`/接 `.p8` 与字体随包核对）

```text
你在 Molis Work 仓库里推进发行批 REL-2 的早启动小 PR `REL-2-PREP`「发行配置去 x64、接通 .p8 公证分支与 SIL OFL/三语字体随包核对」（post-113-8 + 112-1 即可开工，不等 120-2/119-6）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/rel-2.md 为准。

发行批：我没明确说这一批开工之前，只做只读核查和设计（手册「发行批」）；修改 .github/workflows/release-macos.yml 前必须先问我确认；绝不碰 apps/desktop/adapters/tauri/src/{host_log,rollback,main}.rs 或 Cargo.toml/tauri.conf.json（与 REL-3/4 文件分权）。

原需求：specs/archive/repository-anti-corruption/c-end-readiness.md；docs/releases/POLICY.md；docs/releases/CHECKLIST.md

本 PR 交付：
1. `REL-2-1`（流水线部分）：在 tooling/release/profile.mjs 与 .github/workflows/release-macos.yml 聚焦 arm64 单架构（移除老旧 macos-15-intel x64 矩阵），补通 notarization: "api-key"（.p8 + Key ID + Issuer ID）分支（#rel-2-item-1）。
2. `REL-2-3` SIL OFL 字体（Inter Variable + Noto Sans SC 400/500/600 许可随附）与零新增字节 :lang(ja) 系统日文字体栈随包分发核对（#rel-2-item-3；零随包官方包发布者密钥签名）。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

### `REL-2-FINAL`（PR 2，叠在 `REL-2-PREP` 后：签名公证、桌面声明与随包原生组件首次自检）

```text
你在 Molis Work 仓库里推进发行批 REL-2 的收口小 PR `REL-2-FINAL`「arm64 逐件签名公证、桌面声明与瘦身原生组件首次自检」（等 REL-2-PREP、120-2、119-6 与 REL-1-1）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/rel-2.md 的 #rel-2-item-1 与 #rel-2-item-2 为准。

发行批：我没明确说开工之前只做只读核查和设计；动凭据或真实签名公证前先问我确认；仅独占 tauri.macos.conf.json、Info.plist、entitlements 与随包自检恢复代码（不碰 REL-3-A host_log.rs、REL-4-B rollback.rs、REL-4-D 更新器）。

原需求：specs/archive/repository-anti-corruption/c-end-readiness.md；docs/product-operations/产品优化建议.md；docs/releases/POLICY.md；docs/releases/CHECKLIST.md

本 PR 交付：
1. `REL-2-1`（签名公证与声明部分，#rel-2-item-1，决定 84 R-19）：对 Resources 内各 arm64 Mach-O 逐件重签（含内嵌 Node 去 get-task-allow、node-pty arm64、molis-material、120-2 Swift 语音 helper、Computer Helper.app，零 better_sqlite3.node 与 jelly-whisper），补齐 com.apple.security.device.audio-input、NSMicrophoneUsageDescription/NSSpeechRecognitionUsageDescription 与 119-6 NSServices/App Intents 声明，过公证、stapler、spctl 与 /api/platform/shelf 核验。
2. `REL-2-2` 瘦身后 arm64 原生组件随包预置与首次自检恢复（#rel-2-item-2；复用 docs/design/archive/runtime-and-recovery/ 已定样与 zh/en/ja 三语）。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

[ASC]: ../../../assistant-service-connections/spec.md
[CEND]: ../../../archive/repository-anti-corruption/c-end-readiness.md
[P]: ../../../../docs/product-operations/产品优化建议.md
