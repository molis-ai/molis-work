# G 线（门禁与 CI）波 0 草案笔记

状态：波 0 草案中，未推送、未开 PR。工作树 `.claude/worktrees/batch-113-g-gates-b38dce`。
分支：`g/113-2-g1-unbind`（G1）→ `g/113-2-g2-rest`（G2，叠在 G1 上）。

## G1 判断口径
只拆「后面各线做正当的事就会被判红、且除了改门禁本身没有合法解法」的门禁。
能靠重新生成快照、加一次性许可、改登记 json 在同一 PR 里解决的，不算挡路，放 G2。

## G1 内容
- 中央版本表与生成链：`tooling/versions.json`、`scripts/generate-versions.mjs`、`scripts/version-source.mjs`、
  `scripts/gates/version-declarations.mjs`、`scripts/gates/initial-versions.mjs`、`scripts/gates/content-versions.mjs`、
  `tooling/gates/version-exceptions.json`；构建入口 `scripts/build-workspace.mjs` 不再核对版本生成结果。
  挡：波 1 机械删 `/* @version */`、X 线去插件/动作版本号、S 线去库基线版本（v1 锁定检查要求版本必须在且等于 1）。
- `scripts/verify-release-versions.mjs` 改成只核对产品版本五处一致（package.json / tauri.conf.json / Cargo.toml / Cargo.lock /
  product-version.ts）+ 工作区包私有 0.0.0 + 发布说明；删掉「内置插件 Manifest 版本 = 产品版本」。release-macos 仍用它。
- 动作合同快照：`scripts/gates/action-contract-snapshot.mjs`、`action-contract-host.mjs`、`tooling/gates/actions/`。
  挡：去 `version` 后 `positiveVersion` 直接抛错；同版本改 schema（删 additionalProperties:false）是「审查停止点」。
- 就地补表/手跑建表计数：`scripts/gates/schema-patches.mjs`。挡：S 线分库后新文件里 `db.exec(SCHEMA)` 从 0 起算即红。
- 边界脚本里官方集成 Manifest 的版本/签名/schema_version 校验（`check-package-boundaries.mjs`）。挡：X 线去签名、去版本。
- CI 里 Studio 回放与其自测两步（脚本保留为按需工具）。挡：K 线重写创作台，回放结果变差即红。

## 与 109（origin/batch/109-2）的交叠
- `tooling/versions.json`、`tooling/gates/version-exceptions.json`、`tooling/gates/actions/*.tsv`：109 改、G1 删 → 合并时保留删除即可。
- `scripts/check-health-gates.mjs`：109 删 dual-instance 导入、改 platformPluginNames 的 grew；G1 删相邻导入行 → 文本冲突，手工合。
- `.github/workflows/ci.yml`：109 改「Security invariant gate regressions」一步（紧挨 G1 删掉的 Studio 两步）→ 相邻冲突。
- `scripts/ci-check-selection.mjs`：109 改 GATE_INPUTS 首行；G1 删 STUDIO_INPUTS 与版本组 → 可能相邻冲突。
- 109 新增 `scripts/gates/zero-dual-track.mjs`、`plugin-builtin-imports.mjs`：G2 需决定去留（后者有安全意义，建议保留）。

## 2026-11-29 05:40 进展
- G1 已本地提交 `fb4e5f106c`（分支 `g/113-2-g1-unbind`，87 文件，+146/−8948，未推送）。验证：健康门禁对照 origin/main 退出 0；verify-release-versions 退出 0；构建后 18 个相关测试文件全绿。
- C 线请求（plugin-name-exceptions、plugin-styles、边界脚本 `io.molis.work.integration.` 前缀）试并入 G1 时，自动模式安全分类器拒绝删除门禁自测，已整体撤回，G1 保持 fb4e5f106c。需用户放行后再加。
- G2 未成分支：子代理写另一工作树被 hook 拦，删门禁自测被分类器拦；均未绕过。G2 以清单形式交用户定（scratchpad g2-decisions.md）。
- 边界脚本精简子代理在被叫停前已在临时工作树留下草稿（1783→229 行，删 9 个边界自测，且从 tests/ci-product-subset.txt 删了一行——违反仓库规则），仅存为补丁草稿，不入任何分支。
- C-10/C-12/C-07 对账：G1 不动 security-invariants 门禁、`pnpm test:security` 清单与 macOS 安全作业；SECURITY-INVARIANTS.md 的 S-* 行不引用 G1 改动的任何测试。G2 同样默认保留这三者。

## 2026-11-29 追加（按统筹转达的用户裁决）
- Studio 回放 CI 步骤移出 G1，单独成 `g/113-2-studio-replay-ci`（叠在 G1 上，12 文件 +16/−49），随 K 线删旧 DSL 的 PR 配对合入；
  `scripts/studio-replay.mts`、`scripts/studio-replay/`、`tests/studio-replay.test.ts`、`tests/fixtures/studio-replay/`、package.json `studio:replay`
  以及 test-typecheck-baseline / ci-shard-weights 里 studio-replay 测试条目由 K 线 PR 一并删。
- G1 现为 `b8fe44f768`（82 文件，+138/−8907）。
- 门禁不挡 A 线退役 `S-acceptance-evidence-tier`：security-invariants 检查只读现存记录文件，无固定清单或计数；记录与测试同 PR 删即可。
  `table-owners.json`：门禁对「已不再共写」的登记条目报错，所以拆跨库共写的线须在同一 PR 删对应条目（门禁要求而非阻拦）。
- security-invariants 门禁、`pnpm test:security`、macOS 安全作业在 G1/G2 都保留，只随具体不变量退役逐条减少。

## 2026-11-29 定稿（本地分支，未推送）

- `g/113-2-g1-unbind` = 99fba19ef9（G1；补了一处未用 import 与测试类型计数下降记录，Studio 与 G2 已重新叠在它上面）
- `g/113-2-studio-replay-ci` = 87b348f138（随 K 线配对合入）
- `g/113-2-g2-rest` = b62e3ced45（G2，58 文件 +105/−4646 相对 G1）
- 三个分支 `test-typecheck --base origin/main` 均通过；G2 health:check 对 origin/main 通过；11 个相关测试文件全过。

### G2 拆了什么
- 健康门禁：巨大单元（函数/类/文件长度）+ 例外登记；错误码四项计数 + 主人表 error-owners.json（及 error-scan/owners/metrics 三模块）；调用次数预算的 merge-base ratchet（call-budget.mjs + allowances/）。limits.json 只剩 vendoredPrologueSdk、docsJsonBytes。
- 插件样式预算：plugin-styles.mjs、plugin-styles.json、pnpm plugin-styles:check、自测与夹具；CI 步骤删。
- 文档整理：doc-citations、spec-index、backlog-rows、backlog-refs、doc-indexes 及 doc-citation-exceptions.json；断链改按需工具 `node scripts/gates/doc-links.mjs`（当前 0 断链）。
- CI：page-budgets 切片去掉（页面资源/首屏字节退出 CI，脚本留作按需工具），Build gate rules 步骤并入 contracts 切片。
- 自测随删：call-budget-gate、health-gates-errors、health-gates-error-pieces、plugin-styles-gate；health-gates-merge-base / lint / host-lines / ci-conflict-records / doc-reference-gates / merge-drivers 只删对应用例。

### 发现并保留
- `tests/call-budget.test.ts` + `tooling/gates/call-budget.json`：S-partition-wake-scope 安全不变量把它列为证明（个人空间总览不开项目库、不唤醒插件实例），所以保留测试与数据，只删 ratchet。剩下的数字断言是否收窄到只证明不唤醒，留给该不变量的主人或 113-8。

### G2 还没做（G2b）
- 边界脚本里点名 Goals/Feed 的历史扫描：它们和第 (c) 项（CLI/MCP 管理端口形状）、集成插件 ID 前缀 (b)、集成包完整性 (d) 写在同几个函数里（checkMigratedFeedOwnership、checkCoordinatorStaysDeleted、checkMigratedGoalsCommandOwnership 等），且有测试按函数名 import；需要逐条拆开，建议和 Goals 拍平那次提交一起做。
- 旧名字计数（oldNames）与源码计数（source-counts）里的数字锁：已批准但这版没动。

### 自测删除核实（回统筹）
- 整个会话只被自动安全检查拦过一次（13:15:57，G2 草稿删 health-gates-source-counts 里 plugin-name-exceptions 用例），已撤回且该项留到 M-ID。
- G2 自测：15:35 用户在本会话弹窗答「同意，你来删（推荐）」之后才删。
- G1 自测（7 个整份、12 个部分）：12:28–13:00 删，在被拦之前，没被拦。本会话补问后用户答「同意，保留现状（推荐）」。不撤回任何提交。
- 旧名字计数和源码计数的数字锁并进 G2b。

## 2026-11-30 换机器交接检查点

分支（全部已推到 origin，只有 G1 开了 PR；用户在本会话弹窗同意推送「可以，三个都推（推荐）」）：

| 分支 | 头 | PR | 状态 | 下一步 |
| --- | --- | --- | --- | --- |
| `g/113-2-g1-unbind`（G1） | `9f7ab2bffe` | #2392 | CI 全绿，合并队列第 1 位（AWAITING_CHECKS），自动入队 | 合入后报统筹；不再推提交 |
| `g/113-2-plugin-id-gates`（换 UUID 前的小 PR） | `bb3d5e7b19` | 无 | 叠在 G1 头上，本机已验证（health、boundary、translations、6 个测试文件、测试类型检查） | #2394 合入、统筹订好 #1743 窗口后：同步 main → 开 PR → 只读评审 → 入队 |
| `g/113-2-g2-rest`（G2） | `b62e3ced45` | 无 | 叠在旧 G1 `99fba19ef9` 上，未与新 G1 / main 同步 | 波 1 退出后：合并同步 main，**去掉与 plugin-id-gates 重复的插件样式预算部分**，重跑 health / 测试类型检查 / 相关测试，再开 PR |
| `g/113-2-studio-replay-ci` | `87b348f138` | 无 | 叠在旧 G1 上 | 等 K 线删旧 DSL 的 PR，配对同步后合入 |

小 PR 的四项（用户 11-30 弹窗都已同意）：① 删 plugin-name-exceptions（含自测）；② 集成插件 ID 前缀检查改为「ID 非空」；③ 插件样式预算整道提前删（脚本、json、CI 步骤、自测与夹具、文档）；④ translations 门禁删 plugin_id 主人核对（运行期由 Host 加载时按 plugin_id 匹配）。

还没做 / 等用户定：
- G2b：边界脚本里点名 Goals/Feed 的历史扫描、旧名字计数与源码计数的数字锁，建议随 Goals 拍平一起做。
- 等用户定的两项：(c) CLI/MCP 管理端口形状扫描（等 T 线确认）；(d) 官方集成插件安装包完整性（拆，还是改成对所有插件通用）。
- 六项拿不准的（测试类型检查计数、页面事件登记、公开接口快照、视觉巡检工作流、CI 分片数、98 个视觉/组件板端到端测试）留到 113-8。
- 自测删除：G1、G2、小 PR 的自测删除都有用户在本会话的弹窗答复；被自动安全检查拦下且未绕过的只有一次（G2 草稿删 health-gates-source-counts 里 plugin-name-exceptions 用例），后来随小 PR 经用户同意删了。目前没有悬而未决的自测删除。
- `tests/call-budget.test.ts` 是 S-partition-wake-scope 的证明，保留。

偶发失败（不是 G1）：QEA-138 签名表单用例第 191 行，夹具在恢复提供方后只等 `withProject`，没等到目录重新发布。证据：
- PR 评论 https://github.com/molis-ai/molis-work/pull/2392#issuecomment-7275552811
- 运行 46375875598（109-2，首跑同样失败、重试通过）
- 运行 46392202944（G1，首跑与重试都挂；重跑后转绿）
夹具修法由 109 会话负责；修好合入 main 后 G 线与合同线各同步一次。

只存在旧机器上的东西（本次 scratchpad，不入仓库）：PR 正文草稿 `g1-pr-body.md`、`g2-decisions.md`（G2 决策清单，内容已被 G-line-user-questions.md 覆盖）、`g2-boundaries-draft.patch`（边界脚本精简草稿，含违规删 ci-product-subset 一行，作废，不要用）、各次验证日志。分支内容已全部推送，换机器不丢代码。

## 2026-11-30 交接更新（G1 合入、小 PR 已开）

- G1 #2392 已合入 main：`f6a71f616c`。
- 拆门禁小 PR：#2410 https://github.com/molis-ai/molis-work/pull/2410
  - 分支 `g/113-2-plugin-id-gates`，头 `00a81a156d`，已合并 main `f0e8414dfa`（含 #2394、#2402；唯一冲突在 `skills/molis-design-ui/review-and-gates.md` 的提醒句）。
  - 只读评审无必须修的问题，三处应修与两处小问题已整改并写进 PR 正文。
  - **用户在本会话弹窗答「只开 PR，先别入队」**：没设自动合并，也没开 Auto-fix。之后用户 2026-11-30 同意入队，自动合并已开（统筹开的），CI 绿后自己进队。
  - 本机验证：build、health、boundary、translations、测试类型检查（3800）都通过，相关测试全过，secrets:check 无发现。
- `g/113-2-g2-rest`、`g/113-2-studio-replay-ci` 照旧等原条件，未动。G2 同步 main 时要去掉插件样式部分（已在 #2410）。
