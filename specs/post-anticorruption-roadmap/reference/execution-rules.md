# 执行规则

[执行目录](../spec.md) · [参考分类](../spec.md#reference) · [批次与泳道执行手册](batch-runbook.md) · [并行开发指引](../../../docs/system/PARALLEL-DEVELOPMENT.md)

按[决定 85](decisions.md#decision-85)（2026-12-06 拍板，零触碰在途第 `113` 批，盖过[决定 84](decisions.md#decision-84) 项内串行 PR 切法、[决定 34](decisions.md#decision-34) 禁写手子代理、[决定 44](decisions.md#decision-44) 日常 PR 强跑全量），后 113 批全仓统一执行「**开工前按需定档 ＋ 合同冻结先行 ＋ 目录隔离全宽并行 ＋ 少 PR 高内聚 ＋ 三档精准测试 ＋ 零串崩隔离 ＋ 去仪式自治**」：

- **开工前 30 秒研发模式评估（Mode S / L / P / C，不搞一刀切）**：动笔前先按[批次与泳道执行手册第零节](batch-runbook.md) 4 问定档——触碰 `C-01..C-12`/核心引擎换包/CI/发版走 **Mode C**（独占单写手＋用户红线拍板＋独立复验＋引擎换包走 T2）；横跨 `≥3` 目录正交插件/服务或新共享合同走 **Mode P**（`<200` 行 Wave 0 冻结→并行泳道/Swarm＋枢纽锁）；单模块多步骤或依赖未合入分支走 **Mode L**（1 条高内聚分支有序 commit 或栈式分支，禁拆串行小 PR）；单包小修走 **Mode S**（1 短会话＋1 PR，不开 Swarm、不跑 `full-suite`）。
- **Wave 0 合同冻结先行，业务实现全宽并行**：跨模块纯类型 / Manifest / Slot 合同在极薄的合同 PR 一次冻结；接口冻结后，所有下游泳道按同一合同并发开发，**禁止以「等待兄弟专项实现 PR 合入」阻塞自己**；跨专项端到端联调统一收口在阶段关口（`57` / `76` / `90`）。
- **高内聚泳道 PR（严禁串行小 PR 排队）**：一个独立交付域 / 一个目录独占泳道 = **1 个 PR**。**只在目录物理正交、可真正并发开发并同时入队时才拆成多个独立 PR**；同一泳道的前后依赖步骤严禁拆成 2～4 个串行小 PR 排队等合并，而是在同一条泳道分支上按清晰提交连续推完、一次性合并。除 `main` 红了或 `C-01..C-12` 安全缺陷外，严禁单开 `follow-up` / `快修` / `续` 碎尾巴 PR。
- **枢纽文件写锁 ＋ 栈式分支零空等**：枢纽文件（`packages/contracts/*`、`packages/plugin-sdk/*`、`apps/local-host/src/{local-host,project-host,web-server,web-request}.ts`、`apps/workbench/src/{document-shell,renderer,builtin-plugins}.ts`、生成注册表、`.github/workflows/*`）只在专门的合同/底座 PR 修改；并行插件/业务泳道严禁顺手改枢纽文件，确保合并队列零冲突互踢。若泳道 B 确需引用泳道 A 未合入的新类型，直接从 A 切出**栈式分支**立刻开干，严禁刷 CI 空等。
- **三档精准测试（T0 / T1 / T2）**：
  - **T0（编码循环，2～10 秒，免抢全局 `machine-slot`）**：单包编译（`pnpm --filter <pkg> run build` 或 `tsc --noEmit`）+ 单文件测试（`node --test <本模块单测>`）。编码期间**严禁**跑全仓 `pnpm build`、`scripts/run-tests.mjs`、`scripts/affected-tests.mjs` 或 `pnpm health:check`。
  - **T1（PR 定稿提交评审前，全周期只跑 1 次，2～3 分钟）**：跑 1 次精准增量受影响测试 + 1 次 `pnpm health:check`（7 道 `<30s` 护栏）。
  - **T2（`full-suite` 彻底从日常 PR 摘除）**：仅在每日夜间 `main`、阶段关口（`57` / `76` / `90`）及底层引擎换包（`packages/storage`、`packages/kernel`、`@prologue/sdk` 升级）时运行；日常业务/插件/专项 PR **不挂 `full-suite` 标签**。
- **物理防串崩（根治改 A 崩 B）**：插件与业务模块新测试默认使用 `packages/test-kit` **零内置插件内存假宿主**隔离运行，严禁无理由拉起整机 `local-host + 20 插件`，严禁跨插件断言；`tests/ci-product-subset.txt` 收敛至 ≤80 个高信号核心契约与黄金 E2E；发生跨区无关测试失败时先判责任——锁文案字面量、精确总数、私有 DOM 或无关全量插件的白盒脆性测试**当场删改**，绝不迁就。
- **自治并行与零官僚**：泳道内部允许对互不重叠子目录派并发写手子代理；泳道任务单限 ≤50 行（停写百 KB 统筹日志与多轮统筹口径）；PR 与路线图脚本即进度唯一真相（取消每步手工刷 `#1743` 认领板双记账）；严禁在终端里 `sleep` + `gh pr checks` 循环轮询；每个定稿 PR 只做 **1 轮聚焦评审**（只卡 `C-01..C-12` 安全底线、枢纽/合同边界、功能闭环三项）。
- **硬边界不退让**：新平台能力不绑定特定插件；零存量、零迁移、零兼容（决定 70）；只守 `C-01..C-12` 12 条硬安全底线与单 Home 独占写锁；改 CI 工作流、门禁脚本、真实对外发版或花钱动作须先经用户拍板。
- **验收关口纪律**：[`57`](batches/57.md)、[`76`](batches/76.md)、[`90`](batches/90.md)、[`126-3`](batches/126.md#batch-126-item-3) 发现的缺陷按文件主人拆独立修复 PR（或并入对应泳道 PR）先合，验收关口 PR 只交付洁净验收报告与收尾。
- **进度与归属**：本目录是路线书与依赖真相，各批次进度以合并到 `main` 的 PR 与[需求全景图](https://molis-ai.github.io/molis-work/)为准；代码和证据在仓库里，写进对应 PR 说明与批次合入记录。
