## 做了什么

<!-- 一两句：解决什么问题，用户或调用方看到的变化。对应的 spec / 问题编号。 -->

## 开工前检查

<!-- 分档与检查项见 specs/post-anticorruption-roadmap/reference/development-workflow.md。 -->

- [ ] Step-0 批前拆解与模式评估（决定 86 强制前置：拆小检查 → 文件防撞检查 → Wave-0 解耦检查 → 定级）：Mode S（单插件/单独立小功能独立小 PR）/ Mode L（共享耦合 Hub 单主人顺序或栈式小 PR）/ Mode P（薄型 Wave-0 解耦 + 按单插件/单独立功能独立小 PR 并发）/ Mode C（核心/安全/引擎换包/跨包静默重构）
- [ ] 档位：小修 / 独立片 / 大需求；类型（产品线 / 体验与效果 / 横向能力 / 底层与架构，跨几类都写）；按决定 86 **1 插件 = 1 独立小 PR、1 独立功能 = 1 独立小 PR**（彻底禁止跨插件/跨功能大 PR，见 `specs/post-anticorruption-roadmap/reference/batch-runbook.md`）
- [ ] 小修：第 4 节涉及的项与结论写在这里；独立片与大需求：贴 spec 里「开工前检查」一节（含第 4.1 节平台能力检查）
- [ ] 新页面、新交互、新控件或视觉方向变化：贴 spec 决策记录里定样的决定；不涉及写「不涉及」
- [ ] 防腐与代码质量（第 10.1 节）：确认通过**三问准入门槛**（无未过三问的新运行期拦截/强杀/弹窗/锁）、**权限单链防嵌套**（零平行 `*-authority.ts`/TTL/二次白名单）、**不干涉与平台零特例**（无硬编码插件名/私有钩子/业务限额/固定轮询）与**零过渡脚手架**（无临时 `contracts` 标志或全局 `Map`/`WeakMap` 胶水）；七项诊断面逐条写「过」「不涉及（理由）」或「问题」
- [ ] **词表类逻辑（决定 90，[防腐规范 §6](../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#6-word-list-logic-only-for-security-floors-and-necessary-fallbacks-decision-90)）**：本 PR 新增或保留的关键词表、自然语言正则、「按开头/包含某句话」的分支逐处列出（文件:行 → 守哪条 `C-*` / 兜哪个第三方来源 / 单向否决）；业务判断已交给模型或结构化字段；没有写「无」：
- [ ] **不改、不截用户输入（决定 91，[防腐规范 §7](../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#7-never-alter-or-truncate-what-the-person-typed-decision-91)）**：本 PR 碰到的用户输入处理逐处列出（存 / 发 / 显示是否原样；太长时如何交给模型）；没有写「无」：
- [ ] **统筹 ≠ 用户与 `S-*` 由拒变放单列**（有则必列，无写「无」）：若本 PR 涉及用户拍板事项，写明 `decisions.md`/`spec.md` 精确出处；若改动 `S-*` 安全用例或将任何拒绝边界改为放行，单列「由拒变放对照表（原拒绝 / 新放行 / 用户出处 / 新守卫）」并附精准 diff：
- [ ] **写死与不灵活逻辑（[防腐规范第 8 节](../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#8-hardcoded-and-inflexible-logic-whoever-has-the-say-decides)）**：本 PR 新增或保留的写死值（插件出身分支、业务上限与截断、固定超时、模型自由文本解析、复制的清单或地址、写死的语言与时区、改动本人输入）逐处列出（文件:行 → 守哪条 `C-*` / `L5-*` / 第三方格式兜底 / 单向否决 / 目录数据 / 有出处的产品预设）；没有写「无」：
- [ ] 清理（Zero Dead Code 六项清单，第 8.2 节）：核对删净① 死实现 ② 适配胶水 ③ 废开关（零 `if (false)`）④ 废错误码 ⑤ 三语死词条 ⑥ 退役不变量文档与锁旧限制脆测；让什么变多余却没删、为什么；没有写「无」
- [ ] 偏离（第 8.1 节）：和批次文件不一样的地方、理由与记录链接；没有写「无」
- [ ] 预警（第 6 节）：触发了哪几种情形，预警卡和 spec 里结论的链接；没有触发写「无」

## 验证

CI 的 `checks` 作业跑密钥扫描（推送前先跑 `pnpm secrets:check`）、shell 与 Python 检查、护栏（`pnpm health:check` 8 项护栏：安全不变量记录、表的主人、平台不点名插件、测试双加载、拒绝断言 `F-TEST-03`、插件登记表、vendor 来源记录、界面词；只看当前工作树，见 `tooling/gates/README.md`）、包边界（`pnpm boundary:check`）、启动器类型检查、Goal 边界与存储基线、单一外壳与成果声明用例、动作与插件合同（`pnpm test:contracts`），以及改动碰到时护栏与 CI 脚本的自测；Rust（fmt、clippy、test）与 Swift 检查在 macOS 跑；安全不变量（`pnpm test:security`，Linux 安全分片含 Chrome 硬预检与 `--fail-on-all-skipped`）与精简产品子集（`tests/ci-product-subset.txt`，≤80 个高信号用例含黄金浏览器冒烟与 `tests/i18n.test.ts`，不稳定的文件记在 `tests/quarantine.json`，见 `docs/system/PACKAGE-BOUNDARIES.md`「产品子集作业」）也挡合并：PR 与 `merge_group` 均尊重 `test-selection`（`some` 跑命中分片，`whole` 或选择器故障仍 fail-closed 跑完整分片，仅选择器成功且明确 `none` 时跳过）；Linux 探针不挡合并，只记录哪些非浏览器测试文件在 Linux 上通过；重命名或删除清单里的用例要同步改 `tests/ci-product-subset.txt`。按决定 85 三档验证纪律：编码循环走 **T0**（单包 build/`tsc --noEmit` + 单文件 `node --test`，2–10s，免全局机器槽；新插件/模块单测默认使用 `@molis-ai/molis-work-test-kit` 的 `createIsolatedPluginHarness` 零内置插件物理隔离）；定稿提交前仅跑 1 次 **T1**（`pnpm t1`，具体步骤见根目录 `package.json` 的 `t1:steps`）；**T2 全量 `full-suite.yml`（14 分片）不再用于日常 PR**，仅在夜间 `main`、阶段关口（`57`/`76`/`90`）与核心引擎换包（`packages/storage`/`packages/kernel`/`@prologue/sdk`）于 CI 运行，详见 `docs/system/PARALLEL-DEVELOPMENT.md` §5–§7：

- [ ] T0/T1 验证：编码期单包构建 + 单测（新插件/模块单测默认使用 `createIsolatedPluginHarness` 零内置插件物理隔离，无跨插件或脆性文案/总数断言）；改过 `*/src`、`scripts` 或 `package.json` 后在定稿前已执行 1 次 `pnpm build`
- [ ] 护栏通过：`pnpm health:check`、`pnpm boundary:check`、`pnpm lint:ci` 与 `pnpm secrets:check`
- [ ] 公开 API（contracts 各 subpath、插件 SDK、包的 `./contract`）有变化时：在「做了什么」写明对插件和调用方的影响
- [ ] 动作或消费场景（Manifest 声明的，或宿主登记的）的身份、权限、受众、输入输出有变化时：写明对仓库内固定引用的影响并同 PR 改完（开发前阶段原地修改，不升版本、不留旧形状）
- [ ] 改过样式、客户端脚本、`/desktop/pty-client.js` 或字体（按需）：可用 `node scripts/gates/page-assets.mjs --base origin/main` 对照 `tooling/gates/page-asset-budgets.json`；体积明显变大或调高预算时在「做了什么」写明原因与字节数
- [ ] T1 受影响用例：`node scripts/affected-tests.mjs --run` 选出的用例已跑 → 通过 / 失败数（日常 PR 按决定 85 无需跑 `full-suite`）：
- [ ] 效率自检（可选，决定 85）：`pnpm dev:efficiency --hours 24`（仅命中 `TEST_SPAM`/`BUILD_SPAM`/`CI_POLL_LOOP`/`GIT_CHURN`/`COORD_SPAM`/`NON_DEV_RATIO_HIGH > 40%` 红灯时简记纠偏措施）：
- [ ] T2 全量回归（仅阶段关口 `57`/`76`/`90` 或更换核心引擎 `packages/storage`/`packages/kernel`/`@prologue/sdk` 时适用；日常业务/插件/专项 PR 填「不适用，按决定 85 走 T1 + CI 精准分片」）：`full-suite.yml` 运行链接、对应提交、通过 / 失败 / 跳过情况。`node scripts/run-tests.mjs` 不带文件参数会包含浏览器用例，不是非浏览器子集：
- [ ] 本机补验（macOS 专有、定向浏览器或失败复现）：经机器槽（`scripts/machine-slot.mjs`；1–3 个显式非浏览器单测文件走 T0 免槽快路径）运行 `node scripts/run-tests.mjs --jobs 1 <文件…>`；列出文件与结果，不涉及写明：
- [ ] 路线书批次（第 8.4 节）：每个验收编号对应哪个用例或哪次走查，逐项列出，缺一项不合；护栏、脚本、CI 的改动单列「护栏改动」；不是批次 PR 写「不涉及」：
- [ ] 失败逐项说明：与基线（`git worktree add --detach <base>`，同一批文件）对比，哪些是本 PR 引入的、哪些基线就有
- [ ] 脆性测试修改/删除清单与理由（防滑坡红线：仅限硬编码文案、精确总数、私有 DOM 或无故拉起整机的白盒脆测；严禁删改 `C-01..C-12` 拒绝或公开合同断言；无则写「无」）：
- [ ] 界面改动：浅色 / 深色，1440 / 1024 / 390 宽度的截图或走查记录

## 公开合同与 API 影响

<!-- 合同与存储结构变更见 docs/system/CONTRACT-CHANGES.md：开发前阶段（1.0 发布前）不留兼容期、不做旧数据迁移，所有持久化库与带版本文件固定 v1 直接原地改、零 upgrades，同一个 PR 改完所有消费者。 -->

- [ ] 没有改 `packages/contracts` 的导出、`packages/plugin-sdk` 的出口、动作的输入输出 schema、插件 Manifest 格式、MCP 工具名或对外合同 id
- [ ] 改了：写明改了哪几项、消费者清单（仓库内、外部）和是否都在本 PR 改完；公开 API 的变化与影响（开发前阶段不留历史兼容读取或迁移步骤）：

## 评审时看的规矩

<!-- 113-2（决定 70）起这些不再机器核对，规矩照旧（docs/system/DEVELOPMENT-REQUIREMENTS.md 末节）：不加兼容标记与就地补表；DOM 事件在 dom-events.ts 登记；不新增 `.impeccable/` 入库图与根目录条目；Biome 提醒（空 catch、`as unknown as`、浮动 promise、显式 `any`、`console`、`debugger`）。 -->

- [ ] 上面几条有违反的逐条写明理由；不涉及写「无」：

## 基本合同检查

<!-- 改动能力、插件、MCP 工具、动作时勾；规则出处 specs/action-architecture/spec.md §3「基本合同」与 AGENTS.md 硬约束。无关就写“不涉及”。 -->

- [ ] 能力只在自己的声明与实现里注册一次，没有为它改宿主支持名单、工作流程分支、首页动作分支、函数场景枚举或 MCP 工具总表
- [ ] 身份（actor、项目、安装）取自调用上下文，不读输入；密钥只给引用
- [ ] 等模型或外部服务的动作声明 `scheduling: "concurrent"`，返回后先过 `beforeEffect()` 守住 `C-09` 取消/撤权止写（不以单人 CAS 阻断本机保存）；被取消、撤权、停用的调用不写任何业务记录（处理器开始之前就被拒的，调用记录里只留一行「未执行」诊断行，只记谁、什么动作、结果与错误码，不记内容）
- [ ] 插件没有 import 另一个插件的实现；模型调用只经 `horizontal/agent-host`

## 合并前（本批主会话 / 合并队列）

<!-- 决定 85/86/87/88：单轮聚焦评审仅卡 specs/post-anticorruption-roadmap/reference/batch-runbook.md §6 七类硬阻断线；日常 PR 不强挂 full-suite，合并与验证以最终 head 为准。 -->

- [ ] 单轮聚焦评审的[七类硬阻断线](../specs/post-anticorruption-roadmap/reference/batch-runbook.md#六单轮聚焦评审与合入1-次定生死)已全部落实，或被评审明确豁免；评论里贴出对应提交/验证
- [ ] 共享核心（`packages/contracts`、`packages/kernel`、`plugin-sdk`、`plugin-runtime`、`horizontal/agent-host`、`modules`）在最终 head 上已完成 T1 精准受影响测试与护栏；仅核心引擎换包（`packages/storage`、`packages/kernel`、`@prologue/sdk`）或阶段关口（`57`/`76`/`90`）跑完 `full-suite` 并贴运行链接（无取消分片，红的文件只限「main 的夜间全量红了」issue 与 `tests/quarantine.json` 已有项）；日常 PR 写明「不涉及全量」
- [ ] 路线书泳道/批次：清理、需求映射与依赖图更新（适用时）已在本 PR 里做完（[批次执行手册](../specs/post-anticorruption-roadmap/reference/batch-runbook.md)）
- [ ] 在最终 head 上跑过 `pnpm health:check`、`pnpm boundary:check`、`pnpm lint:ci` 与 `pnpm secrets:check`（页面资源按需）
- [ ] 栈式分支（stacked PR）写明父 PR；父 PR 合入后已 `git merge origin/main` 同步一次并确认目标分支
- [ ] 合并队列通过后回读 main 上的合并提交，确认文件树与验证过的 head 一致

## 没做 / 待定

<!-- 有意留下的范围、需要别人决定的事、未验证的部分。 -->

## 交付回执（路线书交付 PR 必填，合入 main 自动结算，无需手改 delivery-status.json）

<!-- 去掉下方代码块围栏，或将下面 4 行直接粘在本节末尾（无须填 PR 号；非交付 PR 写 none）： -->

```markdown
<!-- delivery
# status 可选：done（已合入）| partial（部分合入）| followup（已合入后的小修/文档）
item: <交付号，如 91-3>
status: done
# 仅 status: partial 且下游只等指定分片时取消下一行注释：
# parts: 127-2a
note: 本次完成内容（partial 时写清剩余项）
-->
```
