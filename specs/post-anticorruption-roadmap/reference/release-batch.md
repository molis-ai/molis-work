# 发行批详情

[执行目录](../spec.md) · [参考分类](../spec.md#reference)

<a id="release-batch"></a>

## 发行批（REL）

现在还在开发阶段，只有开发人员在用（用户 2026-11-14 定，[决定 45](decisions.md#decision-45)）。只为对外发行才需要的事——签名与公证、正式授权与审核、随包组件、给外部用户的日志与诊断、合同过渡与副本演练、第二台 Mac 上的验收——从 01～90 拆出来，独立成这一批，像[服务端批](server-batch.md#server-batch)一样另排。以后再有只为对外发行的事，也加进这一批，片号接着往下编。

- **什么时候开工由你定**：01～128 不等它；开工前这一批只做只读核查和设计，不占写手和机器额度。外部要等的（证书、审核、公开文件）可以随时先办，不占开发时间。
- **配置不重写**：发行用到的应用身份、Apple 签名公证、随包运行时、账号与连接服务地址都收在 [26-9](batches/26.md#batch-26-item-9) 的那一份发行配置里，开发档就是现在的行为（按[决定 70](decisions.md#decision-70)不再维护运行期插件发布者签名密钥，签名留待未来插件市场独立服务）。发行批只把发行档填满、把凭据放进它引用的位置、把发行步骤接上，不再改产品代码。`tooling/versions.json` 于 [113-2](batches/113.md#batch-113-item-2) 退役后，应用发版版本直接维护在 `package.json`／`tauri.conf.json`／`Cargo.toml`。
- **M1 在这一批**：M1（第一个装到开发机之外的版本）是 [REL-5](batches/rel-5.md) 的发出；合同兼容起点、读取兼容起算（`docs/system/CONTRACT-CHANGES.md`）都从这时算。服务端批要等 M1 的，等的是 REL-5。
- **批内顺序**：REL-1 随时可办（快慢分流不卡 M1，`.p8` 公证 API 密钥＋细粒度 GitHub App）；REL-2（Apple Silicon `arm64` 单架构，等 `26-9`/`111`/`112-1`/`113`/`119-6`［原 `75-B`］、真实公证等 `REL-1-1`）、REL-3（拆 `REL-3-A`／`REL-3-B` 结清 `BL-812`，等 `26-9`/`70-1`/`111`/`113`）与 `REL-4-B`（秒级库级 `U6`，等 `111`/`112-2`/`113`）互不等待，而 `REL-4-A`（轻量合同过渡 `U5` 与极简 `C-12` 守卫；决定 70 已退役 `U4` 与休眠升级引擎）等第 [90](batches/90.md) 批 Clean v1 封板；[决定 82](decisions.md#decision-82)加两项：`REL-4-C`（平台自有库的轻量结构变更步骤与协议版本标记，等 `90`、`REL-4-A`、`REL-4-B`）→ `REL-4-D`（`arm64` 自动更新，原 `SRV-8-A`，等 `REL-2`、`REL-4-B`、`REL-4-C` 与你备齐的更新源地址和更新包签名密钥）；REL-5 排在第 [90](batches/90.md) 批非服务端全路线 Clean v1 封板及 REL-1～REL-4 之后，以 Clean v1 `1.0.0` 在无开发环境第二台 `arm64` Mac 验收发出并立标（[决定 69](decisions.md#decision-69)/[决定 70](decisions.md#decision-70)已取消历史 `golden-homes/1.0.0` 金样）。
- **轨道**：F（场景引导与发布）；`apps/desktop/` 与发行工作流由 F 落；改 CI 工作流、动凭据和真实账号是红线，先问用户。
- **决定 70 补盲对齐（`SLIM-19`）**：M1 `1.0.0` 首次使用仍须登录，已登录后令牌过期/断网绝不锁死本机 SQLite、只暂停同步（`BLIND-10`），桌面宿主日志落盘轮转不走 `Stdio::null()`（`BLIND-01`，`REL-3-A` 衔接），Desktop Rust 已于 `113-8` 清零遗留升级等待态（`BLIND-08`），生产发行包不含开发态 `/__ui/catalog` 且 `horizontal/evaluation` 默认零常驻（`BLIND-26`／`BLIND-27`）。
- **原编号**：原 26-1～26-4、26-6 整项移到这里，26-5 只移 U5；原 57 的发行部分（第二台 Mac、安装、日志与诊断、U5／U6 演练、合同兼容起点）移到 REL-5；71-2 的字体分发核对移到 REL-2（原 45-2／52-3 官方包正式签名已由[决定 70](decisions.md#decision-70)取消，`REL-2-3` 仅留字体分发核对）。原文件留着编号写去处。


各片的交付、前置与 Goal Prompt 在各自的文件里：[REL-1](batches/rel-1.md)、[REL-2](batches/rel-2.md)、[REL-3](batches/rel-3.md)、[REL-4](batches/rel-4.md)、[REL-5](batches/rel-5.md)。
