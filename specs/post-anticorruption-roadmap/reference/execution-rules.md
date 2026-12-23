# 执行规则

[执行目录](../spec.md) · [参考分类](../spec.md#reference) · [批次与泳道执行手册](batch-runbook.md) · [并行开发指引](../../../docs/system/PARALLEL-DEVELOPMENT.md)

按[决定 85](decisions.md#decision-85)与[决定 86](decisions.md#decision-86)（2026-12-06 拍板，零触碰在途第 `113` 批，盖过[决定 34](decisions.md#decision-34) 禁写手子代理、[决定 44](decisions.md#decision-44) 日常 PR 强跑全量），后 113 批全仓统一执行「**每批开工前强制拆解与模式评估（Step 0）＋ 薄型 Wave-0 解耦先行 ＋ 按单插件/单独立功能拆清晰独立小 PR 并行 ＋ 彻底禁止大规模大 PR ＋ 同 Hub 单主人顺序/栈式推进 ＋ 三档精准测试 ＋ 零串崩隔离 ＋ 去仪式自治**」：

- **【常设关口】每个批次开工前强制拆解与模式评估（Step 0，[决定 86](decisions.md#decision-86)）**：今后**每一个批次**在切任何工作树、写任何代码之前，必须先基于当时 `origin/main` 实码完成四步评估并落字确认（完整清单见[泳道并行执行手册第零节](batch-runbook.md)）：
  1. **拆小检查**：实查代码，看本批还能否继续按**单个插件**或**单个独立功能**拆成独立小 PR（严禁直接接手大杂烩批次打大 PR）。
  2. **文件防撞检查**：实查真实目录、Hub 文件与当前在途 PR（`gh pr list --state open`），分清哪些小 PR 可 100% 物理并行、哪些共享同一 Hub 必须单线排队/栈式推进。
  3. **Wave-0 解耦检查**：判断开工前是否需先合一个 `<200` 行薄型契约/Hub 拆抽屉 PR（`W0-F` / `W0-P` / `W0-S`），避免后续小 PR 互撞。
  4. **模式与验证定级**：为拆出的每张小卡选定开发模式（**Mode S / L / P / C**）与验证级别（**T0 / T1 / T2**）——触碰 `C-01..C-12`/核心引擎换包/CI/发版走 **Mode C**；横跨 `≥3` 目录正交插件/独立功能或新共享合同走 **Mode P**；共享同一耦合 Hub 的顺序小 PR 或依赖未合入上游分支走 **Mode L**（单主人泳道栈式推进）；单包小修/单插件小功能走 **Mode S**。
- **Wave 0 极薄合同与防撞拆抽屉先行，业务小 PR 全宽并行**：跨模块纯类型 / Manifest / Slot 合同及被多路共踩的聚合热点（`locales/`、`agent-definitions/builtin-*`、`tests/prompt-registration.test.ts`）在 `<200` 行极薄 Wave-0 PR 一次冻结拆开；接口冻结后，所有目录正交的单插件/单功能小 PR 全宽并发，**禁止以「等待兄弟专项实现 PR 合入」阻塞自己**；跨专项联调统一收口在非阻断阶段关口（`57` / `76` / `90`）。
- **单插件/单独立功能小 PR 并行，彻底禁止大规模大 PR（决定 86）**：
  - **鼓励拆小并行**：**1 个插件 = 1 个清晰独立小 PR**；**1 个独立功能 = 1 个清晰独立小 PR**（交由 Merge Queue `min=3, max=5` + `test-selection` 精准分片快速批合并，爆炸半径近乎为零）。
  - **严禁大杂烩大 PR**：严禁 1 个 PR 横扫 15～20 个插件、严禁把跨包结构大重构混进运行期功能 PR（如 `62-4B-1` 与 `62-4B-2` 必须分开）、严禁把 Rust + TS + CI 门禁打包成一个大 PR（如 `127-4a/4b/4c`）。
  - **共享耦合枢纽单线小 PR**：共用同一耦合 Hub（`horizontal/plugin-studio/`、`plugins/native/coding/`、`apps/local-host/src/assistant/*`、`packages/ui-host`+`mainline`+`attention`、`apps/desktop/src-tauri` 清单接线、`apps/local-host/src/home-backup.ts`）仍拆成职责单一的聚焦小 PR，但严格收进单一主人泳道按顺序或栈式推进，绝不并发互踩。
  - **禁无意义碎尾巴 PR**：除 `main` 红了或 `C-01..C-12` 安全缺陷外，严禁单开 `follow-up` / `快修` / `续` 碎尾巴 PR。
- **枢纽文件写锁 ＋ 栈式分支零空等**：枢纽文件（`packages/contracts/*`、`packages/plugin-sdk/*`、`apps/local-host/src/{local-host,project-host,web-server,web-request}.ts`、`apps/workbench/src/{document-shell,renderer,builtin-plugins}.ts`、生成注册表、`.github/workflows/*`）只在专门的合同/底座 PR 修改；并行插件/业务小 PR 严禁顺手改枢纽文件，确保合并队列零冲突互踢。若后一张小 PR 确需引用前一张未合入小 PR 的新接口，直接切**栈式分支**（`pnpm worktree:new <b> --from lane/<a>`）立刻开干，严禁刷 CI 空等。
- **三档精准测试（T0 / T1 / T2）**：
  - **T0（编码循环，2～10 秒，免抢全局 `machine-slot`）**：单包编译（`pnpm --filter <pkg> run build` 或 `tsc --noEmit`）+ 单文件测试（`node --test <本模块单测>`）。编码期间**严禁**跑全仓 `pnpm build`、`scripts/run-tests.mjs`、`scripts/affected-tests.mjs` 或 `pnpm health:check`。
  - **T1（PR 定稿提交评审前，全周期只跑 1 次，2～3 分钟）**：跑 1 次 `pnpm t1`（精准增量受影响测试 + `pnpm health:check` + `pnpm boundary:check` + `pnpm lint:ci` + `pnpm secrets:check` + `pnpm typecheck:tests`）。
  - **T2（`full-suite` 彻底从日常 PR 摘除）**：仅在每日夜间 `main`、阶段关口（`57` / `76` / `90`）及底层引擎换包（`packages/storage`、`packages/kernel`、`@prologue/sdk` 升级）时运行；日常业务/插件/专项 PR **不挂 `full-suite` 标签**。
- **物理防串崩（根治改 A 崩 B）**：插件与业务模块新测试默认使用 `packages/test-kit` **零内置插件内存假宿主**隔离运行，严禁无理由拉起整机 `local-host + 20 插件`，严禁跨插件断言；`tests/ci-product-subset.txt` 收敛至 ≤80 个高信号核心契约与黄金 E2E；发生跨区无关测试失败时先判责任——锁文案字面量、精确总数、私有 DOM 或无关全量插件的白盒脆性测试**当场删改**，绝不迁就。
- **自治并行与零官僚**：泳道内部允许对互不重叠子目录派并发写手子代理；泳道任务单限 ≤50 行（停写百 KB 统筹日志与多轮统筹口径）；在途看开放 PR，交付按[收尾规则](batch-runbook.md#delivery-status)只登记一次；严禁在终端里 `sleep` + `gh pr checks` 循环轮询；每个定稿 PR 只做 **1 轮聚焦评审**（只卡 `batch-runbook.md` §6 七类硬阻断线：`C-01..C-12` 与由拒变放审批、三问准入、权限单链防嵌套、不干涉与平台零特例、枢纽/冻结合同/零过渡脚手架、功能闭环与 Zero Dead Code 清单、测试卫生与 CI 防假绿）。
- **硬边界不退让**：新平台能力不绑定特定插件；零存量、零迁移、零兼容（决定 70）；只守 `C-01..C-12` 12 条硬安全底线与单 Home 独占写锁；**统筹 ≠ 用户**（无明确出处不代用户拍板）；改 CI 工作流、门禁脚本、安全拒绝边界由拒变放、真实对外发版或花钱动作须先经用户拍板。
- **验收关口纪律**：[`57`](batches/57.md)、[`76`](batches/76.md)、[`90`](batches/90.md)、[`126-3`](batches/126.md#batch-126-item-3) 发现的缺陷按文件主人拆独立修复 PR（或并入对应泳道 PR）先合，验收关口 PR 只交付洁净验收报告与收尾。
- **进度与归属**：排期和依赖查本目录。交付进度只在 PR 正文末尾写 `<!-- delivery ... -->` 回执块（不手改[交付状态表](delivery-status.json)，合入 `main` 后自动汇入基线并同步[全景图](https://molis-ai.github.io/molis-work/)三个视图；历史基线与手工状态保留在该表）。对应 PR 引用验收证据，批次文件不重复登记。
