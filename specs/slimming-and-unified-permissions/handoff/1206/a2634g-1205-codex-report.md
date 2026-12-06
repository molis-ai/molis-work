# PR #2634 第二轮评审修正 · 写手 Codex

分支 `a/113-a-1205`，基准 `f5f26b230872`。上一轮列出的两处存疑均已修正，改动叠加在原有未提交工作上。构建、执行测试、提交和推送由统筹负责。[上一轮报告](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/a2634f-1205-codex-report.md>)

## 逐项改动与由拒变放清单

| 路径 | 原行为 | 本轮行为及位置 |
| --- | --- | --- |
| 文件导入动作合同 | `title.maxLength = 500`，501 个汉字会在进入导入器前被拒绝 | 合同接受可选的字符串标题。[modules/artifacts/src/artifact-actions.ts:89](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/modules/artifacts/src/artifact-actions.ts:89) |
| 文件导入，带原件 | 显式标题超过 500 个 UTF-16 单元时报 `artifacts.document.input_invalid`，251 个 📚 就会触发 | 标题去首尾空白后非空即可入库。[modules/artifacts/src/artifact-document-import.ts:197](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/modules/artifacts/src/artifact-document-import.ts:197) |
| 文件导入，文本或 HTML | 同样按 500 个 UTF-16 单元拒绝显式标题 | 完整标题进入导入回执、固定版本和文档内容。[modules/artifacts/src/artifact-document-import.ts:224](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/modules/artifacts/src/artifact-document-import.ts:224) |
| 卡片上的选项文字 | 宿主先截到 120 个单元，直接传入更长的选项文字又会被公共卡片校验拒绝 | 宿主将建议标题交给卡片，SDK 接受完整的非空白选项文字。该校验由助理与 Coding 共用。[apps/local-host/src/automation-proactive.ts:40](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/apps/local-host/src/automation-proactive.ts:40)、[packages/plugin-sdk/src/action-cards.ts:131](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/packages/plugin-sdk/src/action-cards.ts:131) |
| 卡片建议记录 | 技能和连接在出卡时分别截到 200 个单元，记录校验也拒绝超过 200 的建议标题 | 两种建议都保存提供方的标题，记录读写接受完整值。[apps/local-host/src/automation-proactive.ts:44](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/apps/local-host/src/automation-proactive.ts:44)、[连接分支:46](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/apps/local-host/src/automation-proactive.ts:46)、[horizontal/automation-recommender/src/offers.ts:41](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/horizontal/automation-recommender/src/offers.ts:41) |
| 已采纳技能回执 | 采纳记录中的技能标题超过 200 个单元，写入或重读会报 `actions.service_unavailable` | 回执接受完整标题，撤销时仍按同一份记录读取。[horizontal/automation-recommender/src/offers.ts:52](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/horizontal/automation-recommender/src/offers.ts:52) |

文件导入省略标题时，沿用 HTML 标题或文件名取名。按本轮“去首尾空白后非空”的要求，显式传入 `""` 现在与纯空白同样返回 `artifacts.document.input_invalid`，旧实现会将空串改用默认标题。共用的 `requiredString` 仍由文件名、来源标识、MIME 等字段调用。该错误码、建议记录读取失败码和卡片选项格式错误都有活跃调用，本轮没有产生废弃辅助函数或三语词条。[文件字段校验](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/modules/artifacts/src/artifact-document-import.ts:282)、[建议记录校验](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/horizontal/automation-recommender/src/offers.ts:58)、[选项格式校验](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/packages/plugin-sdk/src/action-cards.ts:132)

## 回归断言与旧断言核对

- 文件导入用例通过 HTTP 传入带首尾空白的标题。Markdown 使用 501 个汉字，二进制原件使用 251 个 📚（502 个 UTF-16 单元）。两条路径都逐字比较回执、按 ID 和版本读回的标题及 payload 内的标题。另有空串和纯空白两例，检查拒绝后成果列表与原先一致。[tests/artifact-document-import.test.ts:135](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/artifact-document-import.test.ts:135)、[空标题用例:262](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/artifact-document-import.test.ts:262)
- 助理卡片用例通过真实技能包语言文件提供 251 个 📚 的显示名。测试按该完整名字在卡片上选中技能，执行采纳、核对实际开启状态，再撤销并重读磁盘上的建议和回执，分别与原字符串比较。[技能包显示名:112](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/automation-adoption.test.ts:112)、[卡片选择:159](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/automation-adoption.test.ts:159)、[撤销与读回:174](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/automation-adoption.test.ts:174)
- 本轮在这两条路径的既有用例中未找到“标题超过 N 必须拒绝”的断言。上轮已替换的旧截断期望逐条列在下表。

| 基准中的旧断言 | 工作树中的期望 |
| --- | --- |
| SUP-11 原第 277 行要求 99 个 📚 加省略号 | 固定版本标题与完整 HTML 标题相等。[tests/context-onboarding.test.ts:278](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/context-onboarding.test.ts:278) |
| RAC-2253 原第 956 行要求不超过 200 个 UTF-16 单元 | 标题包含完整项目名。[tests/context-onboarding.test.ts:955](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/context-onboarding.test.ts:955) |
| RAC-2253 原第 957 行要求以省略号结尾 | 标题与使用完整项目名生成的本地化摘要标题相等。[tests/context-onboarding.test.ts:956](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/context-onboarding.test.ts:956) |
| RAC-2253 原第 959 行要求恰有 100 个码点 | 上述完整值比较覆盖长度，另保留 Unicode 字符完整性断言。[tests/context-onboarding.test.ts:957](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/context-onboarding.test.ts:957) |

## 统筹构建后的回归清单

下表包含上一轮全部五个文件。本轮两个长标题用例都在已有 owner 测试文件里。

| 覆盖路径 | 测试文件 |
| --- | --- |
| 文件导入与固定版本读回 | [tests/artifact-document-import.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/artifact-document-import.test.ts)、[tests/artifacts-module.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/artifacts-module.test.ts)、[tests/artifacts-actions.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/artifacts-actions.test.ts) |
| 上手材料、原件与摘要 | [tests/context-onboarding.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/context-onboarding.test.ts) |
| 助理卡片采纳、撤销及上一轮并入的偏好读写 | [tests/automation-adoption.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/automation-adoption.test.ts)、[tests/automation-recommendations-assistant.e2e.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/automation-recommendations-assistant.e2e.test.ts) |
| 建议记录及调用权限 | [tests/security-invariants-automation-recommender.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/security-invariants-automation-recommender.test.ts)、[tests/security-invariants-automation-adoption.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/security-invariants-automation-adoption.test.ts)、[tests/automation-recommendations.e2e.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/automation-recommendations.e2e.test.ts) |
| 共用卡片 SDK 及 Coding 消费方 | [tests/action-cards.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/action-cards.test.ts)、[tests/coding-action-cards.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/coding-action-cards.test.ts) |
| 主线安放输出合同及事项引用 | [tests/mainline-place.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/mainline-place.test.ts)、[tests/mainline-items.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/mainline-items.test.ts) |

定向入口为 `node scripts/run-tests.mjs <测试文件>`。共享 SDK 的全量回归按仓库约定由最终提交的 CI `full-suite` 执行。[仓库回归约定](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/docs/system/PARALLEL-DEVELOPMENT.md:123)

## 本轮验证与存疑

- 使用 Node `v24.15.0`。对 `modules/artifacts`、`horizontal/automation-recommender`、`packages/plugin-sdk` 和 `apps/local-host` 分别执行 `tsc --noEmit -p <包>/tsconfig.json`，四项通过。两个改动测试文件的 `node --check` 和工作树的 `git diff --check` 通过。
- 按仓库测试 TypeScript 配置对两个 owner 文件单独检查，并用同一配置比较基准与工作树。卡片文件均为 0 条诊断，文件导入测试均为 18 条。逐条比对错误码、消息和对应源码位置，结果一致。
- 上一轮的两项业务问题均已处理，本轮没有待裁决事项。真实宿主导入、卡片采纳与撤销的运行结果待统筹回归。
