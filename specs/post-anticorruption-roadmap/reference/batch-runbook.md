# 泳道并行研发与交付操作手册（Batch & Lane Runbook）

[执行目录](../spec.md) · [执行规则](execution-rules.md) · [并行开发指引](../../../docs/system/PARALLEL-DEVELOPMENT.md) · [决定 85](decisions.md#decision-85) · [决定 86](decisions.md#decision-86)

> **适用范围**：第 `113` 批合入之后的全部 Molis Work 后续研发（不回溯改动在途 `113`）。本手册按[决定 85](decisions.md#decision-85)与[决定 86](decisions.md#decision-86)（2026-12-06）全面重写，落实「**每批开工前强制拆解与模式评估（Step 0）＋ 薄型 Wave-0 解耦 ＋ 按单个插件/单个独立功能拆清晰独立小 PR 并行（彻底禁止大规模大 PR）＋ T0/T1/T2 三档测试 ＋ 零串崩隔离 ＋ 去仪式自治**」。

<a id="dispatch"></a>

### 怎样接续旧批次

- 先跑 `pnpm roadmap:status [交付号]`（实时合并基线[交付状态](delivery-status.json)、已合 PR 回执与开放 PR），核对最新版 `origin/main` 与原需求。已合入的保留验收缺口，不重做。移交的从承接项进入，原批只补充业务要求、验收和禁区。部分合入的只接续剩余范围。历史例外限于获准的对象、版本与窗口。
- 沿用本次明确选型和实际配置，子代理默认继承。恢复旧会话或跨工具派单先核对实际选择，无法核实时说明。旧批次中的型号、档位、人数、PR 数和旧授权不决定新任务。
- 主会话负责边界、集成和验收。按下节评估分工，独立插件可分工作树并行。共享合同由指定负责人顺序处理，Mode C 保持独占单写手，定稿交独立只读评审。批次特有的先后顺序、单写手要求和额外验收仍有效。
- 界面按[开发流程 §5](development-workflow.md#ui-approval)核对定样与本人确认。已定方案按原决定复用。未定部分先由本人确认，组件板新增部件先补标本并过 D 轨合审。合入前按第六节复核本次提交的差异与证据，依要求收尾、清理并同步有变化的需求映射和依赖。

---

## 零、每个批次开工前强制拆解与模式评估（Step 0 必过关口，决定 86）

> **硬规则**：今后**每一个批次**在切任何工作树、写任何代码之前，必须先基于当时 `origin/main` 实码过完下面 **4 步评估并落字确认**，绝不直接接手大杂烩批次闷头开干：

1. **拆小检查（单插件 / 单独立功能优先）**：对照当时 `origin/main` 实码与本批条目，检查本批还能否继续按**单个插件**或**单个独立功能**拆成独立清晰的小 PR（**1 插件 = 1 独立小 PR、1 独立功能 = 1 独立小 PR**，严禁把多个插件、结构重构与运行期功能、或 Rust+TS+CI 门禁混进一个大 PR）。
2. **文件防撞检查（真并行 vs 同 Hub 单线）**：实查目标目录、枢纽文件与当前在途 PR（`gh pr list --state open`），明确划清哪些小 PR 100% 物理文件正交可立即并发、哪些共享同一耦合 Hub（如 `plugin-studio/`、`coding/`、`assistant/*`、`ui-host/mainline/attention`、`apps/desktop/src-tauri`、`home-backup.ts`）必须收进单一主人泳道顺序/栈式推进。
3. **Wave-0 解耦检查（是否先合 `<200` 行薄抽屉 PR）**：判断开工前是否需先合 1 个 `<200` 行纯接口契约或聚合热点拆抽屉 PR（如 `W0-F` / `W0-P` / `W0-S`），提前化解后续多路小 PR 在 `contracts`/`plugin-sdk`/`locales`/提示词注册表上的互撞。
4. **模式与验证定级（30 秒 4 问选 Mode S / L / P / C ＋ T0/T1/T2）**：为拆出的每张小卡按命中第一条选定唯一模式与验证档位，落字确认后再切工作树开工：
   - 触碰 `C-01..C-12` 安全边界、`packages/storage`、`packages/kernel`、`@prologue/sdk` 换包、CI/护栏、静默结构重构（如 `62-4B-2`）或对外发版 → **Mode C**
   - 横跨 `≥3` 个目录正交的插件/独立功能，或引入跨模块共享公共合同 → **Mode P**
   - 共享同一耦合 Hub 的多步骤顺序小 PR，或依赖尚未合入的上游分支 → **Mode L**
   - 单个插件或单个独立小功能 / Bugfix / 文案微调，不碰枢纽文件与跨模块合同 → **Mode S**

| 模式 | 适用场景 | 组织与分支策略 | 测试与评审纪律 | 严禁动作 |
|---|---|---|---|---|
| **Mode S · 单点独立小 PR** | 单插件独立改造、单独立小功能、Bugfix、文案/文档调整，不改枢纽与共享合同 | **1 短会话 + 1 工作树 + 1 独立小 PR**（`pnpm worktree:new`） | T0 编码循环 → 定稿 1 次 T1 → 单轮快速聚焦评审 → Merge Queue 批合并 | **不开 Swarm**、不写重型设计方案、不跑 `full-suite`、不顺手改枢纽 |
| **Mode L · 单主人 Hub 顺序 / 栈式小 PR** | 共享同一耦合 Hub（如 `coding/`、`plugin-studio/`、`assistant/*`、`ui-host/mainline`）的多张职责单一小 PR，或依赖未合入上游小 PR | **单一主人泳道**，按独立职责拆清晰聚焦小 PR，用 `pnpm worktree:new <b> --from lane/<a>` **栈式顺序推进**（每张小 PR 内部保持有序小 commit） | T0 编码循环 → 每张定稿小 PR 1 次 T1 → 单轮聚焦评审 → 依次入队合入 | **严禁多会话并发互踩同一 Hub**；严禁把整批无关功能揉成几千行巨型大 PR |
| **Mode P · 宽并行 Wave 0 + 多张独立小 PR / Swarm** | 横跨 `≥3` 个目录正交插件或独立功能（如 19 插件单插件升级、`123` 四插件、`SRV-5-A`/`6-B` 按插件），或新共享公共合同 | 先合 `<200` 行极薄 Wave 0 PR 冻结共享轮廓/拆聚合热点 → 按**单个插件 / 单个独立功能**拆独立小 PR 并发开发（可用并行写手子代理）+ **枢纽文件写锁** → Merge Queue（`min=3, max=5` + `test-selection`）批合并 → 阶段关口非阻断联调 | 各小 PR 独立 T0/T1 + `createIsolatedPluginHarness` 隔离；统筹会话保持常驻极薄（摘要 + `#seq` + 波次 `/compact`）；波中合同仅可追加可选字段 | **严禁一个 PR 横扫多个插件**；并行小 PR 严禁顺手改枢纽文件或波中改名/删已冻结合同字段；不干等兄弟专项实现 PR |
| **Mode C · 核心 / 安全 / 引擎换包 / 静默大重构** | 触碰 `C-01..C-12`、`packages/storage`、`packages/kernel`、`@prologue/sdk` 换包、CI/护栏、跨包静默重构（`62-4B-2`）、发版 | **独占单写手** + 必先获得用户红线拍板；专 PR 专用，**零混入无关业务改动** | 真拒绝断言测试（`C-01..C-12`）+ 独立只读 Verifier 复验；底层引擎换包按需在 CI 触发 **T2 `full-suite`** | 严禁跳过用户审批、与业务功能混改、或删改安全拒绝断言 |

---

## 一、核心研发与并行模式（四层架构）

所有后续开发一律按以下四层推进，**绝不靠「先写再返工」硬冲，也绝不靠「串行排队干等」烧时间**：

1. **Wave 0 · 合同冻结层（极薄、纯接口、0.5 天完成）**
   - 任何跨模块共享的公开类型、Manifest 块、Slot 接口、公共事件或动作签名，都在最前面用 **1～2 个极薄的纯合同 PR** 一次冻结（只放类型/接口/最小桩，零业务实现）。
   - 同时把**零代码依赖**的工作（各专项体检定样原型、`REL-1` 物料盘点、`127-4` 词典、上游 Prologue 源码窗口）全部拉到 Wave 0 同步起跑。
2. **Wave 1..N · 目录物理隔离的并行泳道（全宽并发、零冲突）**
   - 合同冻结后，所有下游泳道**同时并行开工**，每个泳道独占清晰的目录边界（如独立插件目录 `plugins/native/<x>/`、独立平台服务目录 `horizontal/<svc>/` 或单模块目录）。
   - **枢纽文件写锁（零合并队列互踢铁律）**：以下枢纽文件**只允许在专门的合同 PR 或底座 PR 改动，并行插件/业务泳道严禁顺手修改**：
     - `packages/contracts/*`、`packages/plugin-sdk/*`
     - `apps/local-host/src/{local-host,project-host,web-server,web-request,project-plugins}.ts`
     - `apps/workbench/src/{document-shell,renderer,immersive-shell,ui-composition}.ts`（原 `builtin-plugins.ts` 已随插件注册表生成机制移除，见下条 `scripts/generate-plugin-registry.mjs`）
     - `scripts/generate-plugin-registry.mjs` 产物、`.github/workflows/*`
   - 物理目录零交集 → 多条泳道同时开发、同时入合并队列，**0 冲突、0 rebase 战争、0 互相踢出**。
3. **栈式分支（Stacked Branches）取代「干等上一个 PR 合入」**
   - 若泳道 B 确需消费泳道 A 尚未合入的新接口/底座，**直接从 A 的分支切预热工作树继续开发**：
     ```sh
     pnpm worktree:new <lane-b> --from lane/<lane-a>
     ```
   - 绝不坐在原地干等 A 跑完评审与合并队列；A 合入 `main` 后，B 一次 `git merge origin/main`（或快进）即可提 PR。
4. **阶段大关口集成（`57` / `76` / `90`）**
   - 兄弟专项之间**通过 Wave 0 合同解耦，互不等待实现 PR 合入**；跨专项的真实端到端联调、全量 `full-suite` 回归与体验收口统一在阶段关口做一次。

---

## 二、开工前 3 分钟检查（零废话）

进入新泳道只做 4 件事，不再写大篇幅开前汇报或手刷 `#1743`：

1. 同步最新远端并查看活跃 PR，确认独占目录无冲突：
   ```sh
   git fetch -q origin main
   gh pr list --state open --json number,title,headRefName
   ```
2. 建预热独立工作树（自动离线安装依赖并在 `pnpm-lock.yaml` 与 `tsconfig*.json` 一致时安全复用构建缓存；严禁在主检出目录写代码、严禁跨工作树用 `git stash`）：
   ```sh
   pnpm worktree:new <name>                         # 默认从 origin/main 建 .claude/worktrees/<name> (lane/<name>)
   pnpm worktree:new <name> --from lane/<parent>    # 栈式分支
   pnpm worktree:new <name> --filter <pkg>          # 顺手完成目标包首轮 T0 构建
   ```
   （无须缓存/安装时可用 `--no-install` / `--no-cache`，或退回 `git worktree add -b lane/<name> .claude/worktrees/<name> origin/main`。）
3. 读本泳道对应批次条目（≤50 行泳道单：输入合同、独占写目录、验收点 ≤3 条）与目标包 `README.md`；核对 `origin/main` 实码，已落完的直接跳过。
4. 涉及需要用户拍板的红线（见第七节）先一次弹窗问清；其余直接开工。

---

## 三、PR 切分纪律（按单插件/单独立功能拆清晰小 PR，彻底禁止大规模大 PR，决定 86）

- **黄金粒度（Merge Queue `min=3, max=5` + `test-selection` 精准分片已就绪）**：**1 个插件 = 1 个清晰独立小 PR**；**1 个独立功能 = 1 个清晰独立小 PR**。
- **彻底禁止大规模大 PR**：
  - **严禁** 1 个 PR 横扫 15～20 个插件（如 19 插件基础升级 `111-2`/`104-1b`/`127-2b`/`91B-2..3`、`SRV-2-B`/`5-A`/`6-B` 均必须拆成 **1 插件 = 1 独立小 PR** 并行推进）；
  - **严禁**把跨多包纯结构大重构混进运行期功能 PR（如 `62-4B-1` 运行期功能与 `62-4B-2` Mode C 静默重构必须拆分）；
  - **严禁**把 Rust + TS + CI 门禁打包成一个大 PR（如 `127-4a`/`127-4b`/`127-4c` 必须拆分）。
- **独立并行小 PR vs 同 Hub 单线小 PR**：
  - **目录物理正交、可真正并发的独立插件 / 独立功能**（如 `115-9` Git 插件、`123` 四插件、`125-2` Todo、`124-4` 离线 Office、`126-2` 外观、19 插件各自小 PR）→ **全宽并发拆独立小 PR**，谁先合入立刻解锁对应下游；
  - **共享同一耦合 Hub 的顺序子功能**（如 `horizontal/plugin-studio/`、`plugins/native/coding/`、`apps/local-host/src/assistant/*`、`packages/ui-host`+`mainline`+`attention`、`apps/desktop/src-tauri` 清单接线、`home-backup.ts`）→ **仍按清晰单一职责拆聚焦小 PR**，但由**单一主人泳道**用栈式分支顺序推进（`pnpm worktree:new <b> --from lane/<a>`），绝不并发互踩，也不揉成一个几千行大杂烩 PR。
- **严禁无意义碎尾巴 PR**：除 `main` 红了或 `C-01..C-12` 安全缺陷须立即热修外，小修、文案微调、非阻断评审意见一律随当前小 PR 修完合并，不另开 `follow-up` / `快修` / `续` 尾巴 PR。
- **合并队列批合并**：多个互不碰枢纽文件的独立小 PR 分别按[入队条件](#queue-entry)进入受保护的合并队列，由 Merge Queue（`min=3, max=5`）＋ `test-selection` 精准分片自动批合并，单 PR 爆炸半径近乎为零。

---

## 四、三档精准测试纪律（T0 / T1 / T2，砍掉 90% 无效测试）

> **铁律**：禁止「改几行代码 → 跑全仓 `pnpm build` → 抢全局 `machine-slot` → 跑 `run-tests.mjs` 几十个无关文件」。

| 档位 | 时机 | 允许执行的命令 | 目标耗时 | 严禁动作 |
|---|---|---|---|---|
| **T0 · 编码循环** | 写代码与局部自调 | 单包构建 `pnpm --filter <pkg> run build`（或 `pnpm --filter <pkg> exec tsc --noEmit`）+ **单文件单测 `node --test <单测文件>`** | **2～10 秒** | **严禁**跑全仓 `pnpm build`、`scripts/run-tests.mjs`、`affected-tests.mjs`、`health:check`；**不抢全局 `machine-slot`** |
| **T1 · 提交前关口** | 整个泳道代码定稿、准备开 PR 前（**全生命周期只跑 1 次**；评审意见批量改完后再跑 1 次） | ① `pnpm build`（仅构建变更包及其上游）<br/>② `node scripts/affected-tests.mjs --run`（精准受影响用例）<br/>③ `pnpm health:check`（8 项 `<30s` 护栏）+ `pnpm boundary:check`<br/>④ `pnpm secrets:check` | **2～3 分钟** | 禁止每改一个小函数就重跑 T1；禁止把受影响大清单反复重跑 |
| **T2 · 全量 `full-suite`** | **彻底从日常 PR 摘除！** 仅在以下 3 种情况触发：<br/>① 每日夜间 `main` 定时任务<br/>② 阶段大关口（`57` / `76` / `90`）<br/>③ 真正更换底层引擎（`packages/storage`、`packages/kernel`、`@prologue/sdk` 换包） | `.github/workflows/full-suite.yml`（14 分片，62 条核心 E2E） | 异步 / 关口一次 | **严禁日常业务、插件、专项 PR 挂 `full-suite` 标签** |

### 零串崩测试铁律、存量童子军法则与脆测防滑坡红线（根治「改 A 崩 B」）

1. **包级物理隔离（默认内存假宿主）**：业务插件与模块新增测试，**默认使用 `@molis-ai/molis-work-test-kit` 的 `createIsolatedPluginHarness` 零内置插件内存假宿主隔离夹具**（只加载被测插件本身，物理上不挂载其他 19 个插件和整机 Workbench，跨插件误调立抛 `ISOLATED_HOST_CROSS_PLUGIN_DENIED`）。无真实跨插件编排需求，**严禁在单测里启动整套 `local-host + 20 插件`**。
2. **禁止跨插件断言**：插件 A 的测试不得断言插件 B 的存在、默认插件总数、侧栏项数、具体中英文文案字面量或非公开 DOM 结构。
3. **E2E 只写黄金路径**：浏览器 E2E 仅覆盖端到端核心用户路径（`tests/ci-product-subset.txt` 控制在 ≤80 个高信号文件），定位元素强制走 `data-testid` / ARIA 语义角色，零 `≥500ms` 硬 `sleep`。
4. **存量重测童子军法则（Boy Scout Migration）**：第 `113` 批之后的任一泳道只要改到某个插件，顺手将该插件下仍启动整机 `local-host` + 全部内置插件的重型单测迁移至 `createIsolatedPluginHarness`，并清理重复冗余测试，持续还清历史测试债务。
5. **脆测防滑坡红线与 `F-TEST-03` 禁令（Strict Anti-Slippage）**：合理改动导致无关测试红了时，先判责——**允许当场修改或删除的仅限白盒脆性测试**（硬编码文案字面量、精确插件/侧栏总数、私有 CSS/DOM 结构、或无故拉起全量无关插件）；**严禁**借清理脆测为名触碰、放宽或删除任何 `C-01..C-12` 安全拒绝断言或公开合同断言！所有拒绝断言严禁使用无匹配器、双参裸字符串/`undefined` 或恒真匹配器（`() => true`、`Boolean`、`{}`、`/.*/`）的 `assert.throws` / `assert.rejects`（`F-TEST-03`，会被 `pnpm health:check` 在全仓测试文件拦截）。凡修改或删除脆性测试，**必须在 PR 说明中逐条列出测试文件与删改理由**，由单轮聚焦评审把关防滑坡。

---

## 五、并行自治与去仪式规则（回收空转 Token）

1. **并行写手子代理与单插件/单功能独立小 PR（决定 85/86 盖过决定 34）**：面对**互不重叠的独立插件或独立功能子目录**，鼓励派出并发写手子代理在各自隔离工作树中同时开发，并**各自产出清晰独立的小 PR** 经 Merge Queue 批合并（仅对同模块内部紧耦合文件汇总到同一聚焦小 PR）。不再搞多会话互相发几千条 `SendMessage` 协商排班，也不再把全批揉成一个巨型大 PR。
2. **泳道任务单限 ≤50 行**：拒绝动辄百 KB 的巨型统筹日志与「统筹口径（二十四）」式反复重写。每条泳道只写清 4 项：输入合同、独占写目录、交付点、验收点（≤3 条）。
3. **进度只登记一次**。开工建 Draft PR 占位，交付时只在 PR 正文写一次[回执](#delivery-status)。
4. **严禁 `sleep` + `gh pr checks` 循环轮询**：提交 PR 或入合并队列后，**禁止在终端里写循环 `sleep` 刷 CI 状态**；立刻切去推进下一条泳道或栈式分支，待事件通知或阶段收口时一次检查。
5. **代码与文档同 PR 随改随清（Zero Dead Code 六项清单）**：本泳道拆除或替换旧机制时，必须在同 PR 连根清零以下 6 项，不留「合后审计 PR」：① 死实现代码 ② 受迫适配胶水 ③ 废弃配置开关（禁 `if (false)` 或默认关旧分支）④ 废弃错误码 ⑤ 三语死词条 ⑥ 退役不变量文档与仅锁旧限制的脆测。
6. **周期性 Token 与时效自检（`pnpm dev:efficiency`）**：三节点主动止血，把非开发空转长期压在 `< 30%`（详见 `docs/system/PARALLEL-DEVELOPMENT.md` §5.2）：
   - **会话中段脉检**（约每 30 分钟 / 25 次工具调用，或连续 2 次测试/CI 失败后）：运行 `pnpm dev:efficiency --hours 4`，命中任一红灯（`TEST_SPAM`、`BUILD_SPAM`、`CI_POLL_LOOP`、`GIT_CHURN`、`COORD_SPAM`、`NON_DEV_RATIO_HIGH > 40%`）立即停下纠偏（切回 T0 单文件 `node --test`、改用 `createIsolatedPluginHarness`、切栈式分支或删改脆测）；
   - **PR 定稿 T1 交接**：运行 1 次 `pnpm dev:efficiency --hours 24`，有红灯即在 PR 说明中记录纠偏措施；
   - **每周 / 阶段关口（`57`/`76`/`90`）**：运行 `pnpm dev:efficiency --hours 168` 复盘整波效率。
7. **会话长度分角色治理（Coordinator vs. Writer）**：
   - **写手 / 泳道会话（Writer）**：短平快，单泳道 PR 合并或交接后立即收尾关闭并清掉工作树，不在同一写手上下文里跨多波长期累积；
   - **统筹会话（Coordinator）**：保持**常驻连续**，通过**极薄上下文**维稳——只保留结构化短摘要与消息序号（`#seq`）引用，严禁把大文件源码、完整 diff 或冗长测试日志原样贴进统筹会话，并在每个波次（Wave）边界执行 `/compact`。

---

## 六、单轮聚焦评审与合入（1 次定生死）

<a id="delivery-status"></a>

**开工即开 Draft PR 占位，交付结果只在 PR 正文写一次回执，平时不再手改 `delivery-status.json`。** 分支名或标题开头标明交付号。只读核查、暂停、缺少前置或无写入授权时只报告现状，不建占位 PR、不写回执。

- **开工占位（遵循 `AGENTS.md` 外部动作红线：仅在用户已明确下达对应批次开工与推送/建 PR 授权时执行 `--claim`；未获推送授权或只读任务严禁推送与建 PR）**：过完 Step 0 切出工作树后，第 1 步立刻推一个空提交并建指向 `main` 的 Draft PR（推荐 `pnpm worktree:new <lane> --claim <交付号> --title "<简述>"`；使用 Codex 等自有工作树时执行 `git commit --allow-empty` + `git push -u origin HEAD` + `gh pr create --draft --base main --title "<交付号> · <简述>"`）。事件驱动工作流约 1 分钟内把看板切为「实施中」，避免多会话撞车；转评审执行 `gh pr ready`，中途放弃关掉 PR 即自动释放。
- **PR 正文结构化回执（合入前由 PR 门禁自动校验）**：转 Ready 合入前，在指向 `main` 的 PR 正文末尾添加以下块（**无需填 PR 号，无需编辑 [delivery-status.json](delivery-status.json)**，彻底避免并行合并冲突与栈式子 PR 号误填）：
  ```markdown
  <!-- delivery
  # status 可选：done（已合入）| partial（部分合入）| followup（已合入后的小修/文档）
  item: 91-3
  status: done
  # 仅 status: partial 且下游明确只等指定分片时取消下一行注释：
  # parts: 127-2a
  note: 本次完成内容（partial 时写清剩余项）
  -->
  ```
  - 单个 PR 覆盖多项时用 `---` 分隔多条记录；标题/分支带交付号但不应改动路线图状态的 PR 显式写 `<!-- delivery\nnone\n-->`。
  - 只交一部分时 `status` 填 `partial` 且 `note` 写清已做与剩余；下游只依赖指定分片时才填 `parts`（对应 [delivery-titles.json](../../../tooling/roadmap-panorama/delivery-titles.json) 的 `aliases`）；整项达到交付要求才填 `done`；已合入后的验收整改或文档补充填 `followup`（不降级原状态）。工程、实操和本人验收分开留证，仅待本人验收的列入 [BACKLOG](../../BACKLOG.md)。
- **自动结算与零 PR 纠偏**：PR 合入 `main` 后，工作流自动读取 `base=main` 的已合 PR 编号与回执，约 1 分钟内同步[全景图](https://molis-ai.github.io/molis-work/#order)和机器可读 `status.json`（本地用 `pnpm roadmap:status` 实时查询）。合入后若发现漏填、需把 `partial` 改为 `done` 或修正说明，直接 `gh pr edit <PR号>` 改该 PR 正文回执块即可自动重刷，无需单开状态 PR。历史基线与手工状态（`暂停`、`无需处理`）保留在 [delivery-status.json](delivery-status.json)，阶段关口（`57`/`76`/`90`）按需折叠。
- **改路线书前置须当场核对指纹**：改动 `specs/post-anticorruption-roadmap/**` 若触发新的「核对前置」，PR 门禁会在合入前直接阻断并打印 `review_inputs.py` 命令，当场核对更新 `reviewed-inputs.json` 后再合入。

1. **只审定稿**：PR 完成 T1 验证、CI 绿灯后再触发 **1 轮聚焦评审**（派 1 个只读评审子代理逐 commit 看完整 diff）。
2. **只卡七类硬阻断线（全仓唯一规范源，其余文档只链接此处）**（其余风格偏好、文案措辞或可选重构仅作非阻断备注，绝不打回、不重跑 CI）：
   - ① **`C-01..C-12` 硬安全底线与裁决边界**：核查密钥、路径、SSRF、XSS、命令注入、写副作用单链、撤权零写入、跨分区隔离与并发去重权限校验；凡引用「用户已拍板」须核到 `decisions.md`/`spec.md` 明确出处（**统筹 ≠ 用户**），凡改动 `S-*` 安全用例或将拒绝变为放行必须在 PR 单列「由拒变放对照表」并附精准 diff 获用户批准；
   - ② **运行期限制三问准入门槛**：任何新增运行期拦截、超时强杀、确认弹窗、只读锁、拒存/拒装或前置条件未同时答过三问（① 守 `C-01..C-12` 或防不可逆外部损毁 ② 无法前移至规范/Skill/Studio Advanced Settings ③ 无法改为默认放行+即时生效+撤销/温和提醒；用户逐条裁决的交互视同已过三问）一律打回；
   - ③ **权限单链防嵌套**：所有权限、审批与跨时间授权必须直走 `UnifiedPermissionService`，严禁私建平行 `*-authority.ts`/`*-policy.ts`/`*-grants.ts`、人工 TTL、环境/inode 失效锁、卸载清权或非底线二次白名单；
   - ④ **不干涉原则与平台零特例**：严禁平台审查/截断/强杀健康插件或替用户做主（禁单人 CAS 阻断本机保存、禁硬编码插件名/编译期私有钩子/固定业务轮询/业务大小与条数上限；只有一种插件，禁 Manifest `kind`、按出身分叉或把账号生命周期绑死在单一插件［决定 95］；禁用关键词表或自然语言正则做业务与使用流程判断、禁把自家写出的文字读回当状态，保留的词表须逐处注明守哪条底线或兜哪个来源，见[防腐规范 §6](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#6-word-list-logic-only-for-safety-floors-and-necessary-fallbacks-decision-90)，决定 90；不截、不改写用户输入，见防腐规范 §7，决定 91；禁按插件出身分支、静默截断、让模型按格式写文字再解析、复制他人清单与地址、写死语言与时区，保留的写死值须逐处注明例外，见[防腐规范 §8](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#8-hardcoded-and-inflexible-logic-whoever-has-the-say-decides)；禁平台词典句子写死插件名、禁拿插件显示名做判断，插件名只经 `{plugin}` 空位由插件自己提供，见[防腐规范 §9](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#9-ui-text-ownership-decision-97)，决定 97）；
   - ⑤ **枢纽文件写锁、冻结合同边界与零过渡脚手架**：并行小 PR 严禁越界修改枢纽文件、破坏 Wave 0 冻结合同（波中仅可追加可选字段）、跨包 deep import，或向 `contracts` 塞临时布尔/标志、建全局 `Map`/`WeakMap` 过渡胶水；
   - ⑥ **功能闭环与 Zero Dead Code 清单**：声明的功能与 T0/T1 核心断言真实落地；退场项已按清单（死实现 / 适配胶水 / 废开关［零 `if (false)`］/ 废错误码 / 三语死词条［删了最后一处引用的词条同 PR 各语言一起删，决定 97］ / 退役不变量文档、指引文档与旧测）同 PR 清零（协议删改须全文搜旧符号同步清理）；早批对即将删改模块只做最小止血、不精修（决定 84 ⑧）；
   - ⑦ **测试卫生与 CI 防假绿**：新插件/模块单测默认 `createIsolatedPluginHarness` 物理隔离，禁按批次建碎测试文件（回归并入主人测试文件）；禁 `F-TEST-03` 单参、双参裸字符串/`undefined` 或恒真匹配器（`() => true` 等）`assert.throws`/`assert.rejects`；跳过不等于通过（`--fail-on-all-skipped`），`S-*.md` 全文引用、`test:security` 与 `*-security.test.*` 失败均不自动重试（D15），`tests/quarantine.json` 条目须有主人与到期日；PR 列出的脆测删改理由成立（仅限白盒脆测，绝不削弱 `C-01..C-12` 或公开合同断言）。
3. **集中修正**。阻断项一次改完，重跑 T1 与 CI，复核修复和受影响部分。按下方条件入队。
4. **出队处理**。先核实失败原因。解决冲突或更新提交后补齐受影响的验证，按当前头重新核对入队条件。
5. **合并后清理**：合入即删除该泳道工作树与临时分支，不留僵尸工作树占用磁盘。

<a id="queue-entry"></a>

**入队条件**　确认用户授权覆盖本次合入，仓库与目标分支正确，当前完整头提交已获独立评审、所需合审和必需检查通过，红线已按第七节处理。使用 `gh pr merge --repo molis-ai/molis-work --match-head-commit <已核对的完整头提交> <PR号> --squash` 进入受保护队列。头提交有变化就重新核对。入队后核实实际合入结果。

---

## 七、红线与特殊批次（必须停下问用户）

以下事项仍是不可越过的红线，遇上先一次攒齐弹窗问用户，其余实现细节自主推进、不打断用户：

- **统筹 ≠ 用户（出处核验硬规）**：统筹会话与任何子代理皆无权代用户拍板。凡宣称「用户已拍板/知悉」，必须核到 `decisions.md` 或对应 `spec.md` 明确原话出处，查不到即按未定补问用户；绝不以「统筹定」覆盖或放宽安全边界。
- **不可妥协红线**：触碰 `C-01..C-12` 安全底线、修改 `S-*` 拒绝边界或任何「由拒变放」（须单列对照表与精准 diff）、修改 `.github/workflows/*` 或门禁脚本、降低/删减原需求核心验收、引入真实付费或对外发布、界面大方向首次视觉定样、更改公开跨包合同破坏既有调用方。
- **服务端批（`srv-N`）**：开工时机由用户明确指令（[决定 24](decisions.md#decision-24)）；未获开工前只做只读核查与设计。
- **发行批（`rel-N`，[总则](release-batch.md#release-batch)）**：开工时机由用户明确指令（[决定 45](decisions.md#decision-45)）；动签名证书、钥匙串、真实账号或发版配置须用户确认。

---

## 八、已知代价与硬兜底（5 条安全阀）

加速模式并非免费午餐；以下 5 项已知代价必须用对应硬兜底长期守住，绝不因赶进度省掉：

| # | 已知代价 | 强制兜底规则 |
|---|---|---|
| 1 | **隐式回归延迟暴露**（日常 PR 摘除 `full-suite` 后由夜间全量兜底） | `main` 夜间全量一旦变红，由引入泳道在 **1 个工作日内**修复（或带 owner 与 `≤30d` 到期日登记进 `tests/quarantine.json`）；凡涉及**动态 `import()`、字符串拼接路由或运行时反射**的改动，T1 时必须显式加跑受影响消费者测试，禁止盲信静态 `affected-tests`。 |
| 2 | **Wave 0 合同波及面**（上游接口出错会波及多条并行泳道） | Wave 0 合同 PR 只冻结最小稳定公开轮廓（**`<200` 行纯类型/接口**，认真审阅后再开波）；并行泳道开跑后统一通过**向后兼容的可选新增字段**演进，严禁波中随手改名或删除已冻结字段。 |
| 3 | **合并队列批合并等待**（`min=3`、`HEADGREEN`、5 分钟攒批窗） | 严禁在 5 分钟窗口内原地空等，立刻切去推进下一条泳道或栈式分支；批次失败触发二分时，重新入队前先读清自己那份失败日志；任何合并队列或 CI 配置变更均属红线，须先经用户确认。 |
| 4 | **清晰独立小 PR 的评审纪律**（确保不退化为大杂烩 PR 或碎尾巴 PR） | 严格守住「1 插件 = 1 独立小 PR、1 独立功能 = 1 独立小 PR、绝不打跨插件/跨功能大 PR」；单张聚焦小 PR 内部仍按清晰有序 commit 组织（数据/合同 → 逻辑 → UI → 隔离测试），单轮聚焦评审**逐 commit** 对照七类硬阻断线（见 §6）把关。 |
| 5 | **脆测清理防滑坡**（误把真回归当脆测删掉） | 仅允许修改/删除白盒脆性测试（硬编码文案、精确总数、私有 DOM、无故拉起 20 插件整机）；**严禁**触碰、放宽或删除任何 `C-01..C-12` 安全拒绝或公开合同断言；所有被删改脆测及理由**必须逐条写入 PR 说明**，由单轮聚焦评审核查。 |
