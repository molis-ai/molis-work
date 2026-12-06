# PR #2634 · 第 113 批 A 线评审修正

写手 Codex，分支 `a/113-a-1205`，基准 `f5f26b230872`。四项修正已写入工作树。四个包的类型检查、8 个无宿主单测和上手导入的 SQLite 读回检查通过。构建、完整宿主回归、提交和推送由统筹负责。

## 逐项改动与「由拒变放」清单

| 位置 | 旧行为 | 现在 | 依据与证据 |
| --- | --- | --- | --- |
| [modules/artifacts/src/validation.ts:28](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/modules/artifacts/src/validation.ts:28) | 登记成果版本时，标题超过 200 个 UTF-16 单元报 `artifacts.artifact.input_invalid` | 共用存储校验只要求去掉首尾空白后为非空字符串。标题字段没有单独的物理或安全长度上限 | 长标题通过登记返回，并从固定版本按原值读回。[tests/artifacts-module.test.ts:268](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/artifacts-module.test.ts:268) |
| [context-onboarding-adopt.ts:50](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/apps/local-host/src/context-onboarding-adopt.ts:50)、[同文件:57](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/apps/local-host/src/context-onboarding-adopt.ts:57)、[同文件:107](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/apps/local-host/src/context-onboarding-adopt.ts:107) | 脱敏材料、带原件材料和摘要都先截标题，再加省略号 | 两种材料直接传 `ref.title`，摘要直接传完整本地化标题。已删 `artifactTitle` 和该文件的 `cutHead` 导入 | 现有 SUP-11 和 RAC-2253 改为读回完整标题，见下表 |
| [packages/contracts/src/services/mainline.ts:321](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/packages/contracts/src/services/mainline.ts:321) | `mainline.place` 的输出合同将超过 20 项的 `items` 判为无效 | 合同接受整组引用，每项仍须带 `kind` 和 `id` | 用公开合同校验一组 32 项引用通过，再加入缺少 `id` 的引用仍被拒绝。[tests/mainline-place.test.ts:32](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/mainline-place.test.ts:32) |
| [preferences.ts:30](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/horizontal/automation-recommender/src/preferences.ts:30) | 一条已存偏好的标题过长就会让整份偏好无法读取 | 长标题可原样解析 | 扫描报告可读回全部偏好及完整标题。[tests/automation-adoption.test.ts:60](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/automation-adoption.test.ts:60) |
| [preferences.ts:85](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/horizontal/automation-recommender/src/preferences.ts:85) | 在报告中更改偏好时只写标题的前 200 个单元 | 更改结果和持久化记录都保留完整标题 | 修改为 `ignored` 后核对返回值，再用新服务实例读回。[tests/automation-adoption.test.ts:63](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/automation-adoption.test.ts:63) |
| [preferences.ts:107](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/horizontal/automation-recommender/src/preferences.ts:107) | 批量隐藏建议时逐条截短标题 | 批量隐藏保存提供方给出的完整标题 | 分两次隐藏后逐项比较，重新显示一项后再核对所有剩余项。[tests/automation-adoption.test.ts:43](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/automation-adoption.test.ts:43) |

带原件材料原先会把长标题补入缺少该标题的可读正文。为保留这条已有内容约定，第 60 行的 `> 200` 只决定是否在正文里补写标题。短标题材料和脱敏材料都保持原有正文。共享 `cutHead` 仍由上手材料分段调用。成果输入错误码和建议服务不可用错误码另有实际调用，没有因此废弃的三语词条。相关包 README 也没有这三处业务上限的说明。[正文补写](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/apps/local-host/src/context-onboarding-adopt.ts:60) · [分段调用](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/apps/local-host/src/context-onboarding-parts.ts:23) · [非空输入校验](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/modules/artifacts/src/validation.ts:22) · [偏好记录校验](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/horizontal/automation-recommender/src/preferences.ts:25)

## 测试归并与旧断言

`tests/automation-recommendations.test.ts` 在本分支不存在。已将 `tests/automation-preferences.test.ts:8` 的 BLIND-28 用例并入指定的备用 owner，删除原文件。原用例比较全部偏好以及重新显示一项后的剩余列表，两条断言均保留。新增断言覆盖长标题在两种写入和重开读取中的实际值。[tests/automation-adoption.test.ts:43](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/automation-adoption.test.ts:43)

| 基准提交中的旧断言 | 本次期望与位置 |
| --- | --- |
| SUP-11，第 277 行要求材料标题等于 99 个 📚 加省略号 | 读回标题必须等于原 HTML 标题 `heading`。正文含完整标题、原始文件逐字节一致及 Pages 正文的断言均保留。[tests/context-onboarding.test.ts:278](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/context-onboarding.test.ts:278) |
| RAC-2253，第 956 行要求标题不超过 200 个 UTF-16 单元 | 读回标题须包含完整项目名。[tests/context-onboarding.test.ts:955](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/context-onboarding.test.ts:955) |
| RAC-2253，第 957 行要求标题以省略号结尾 | 读回标题须等于用完整项目名生成的本地化摘要标题，含原后缀。[tests/context-onboarding.test.ts:956](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/context-onboarding.test.ts:956) |
| RAC-2253，第 959 行要求标题恰有 100 个码点 | 同一处完整字符串相等断言替代固定长度，原有 Unicode 完整性断言保留。[tests/context-onboarding.test.ts:957](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/context-onboarding.test.ts:957) |

## 验证与统筹回归

- Node `v24.15.0`、pnpm `11.9.0`。对 `packages/contracts`、`modules/artifacts`、`horizontal/automation-recommender` 和 `apps/local-host` 分别运行 `tsc -p tsconfig.json --noEmit`，均通过。`git diff --check` 通过。
- `pnpm api:update` 成功，生成器报告 0 写入、0 移除。快照记录的签名仍是 `ActionDefinition<TaskPlaceRequest, TaskPlaceResult>`。变化在输出 JSON Schema 的数组约束。[tooling/gates/api/contracts/services/mainline.txt:1257](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tooling/gates/api/contracts/services/mainline.txt:1257)
- 无宿主测试直接经 Node 和 tsx 加载对应包的当前源码。成果模块 6/6、BLIND-28 1/1、主线输出合同 1/1。标准测试入口准备环境时尝试监听回环端口，沙箱返回 `EPERM`。直跑使用独立 Home 和规范化的临时路径，与标准入口的文件读取条件一致。
- 单独调用上手采纳函数，经实际文件导入器写入临时 SQLite，再逐项读回带原件材料、脱敏材料、短标题材料和本地化摘要。材料正文及脱敏材料无原件的断言通过。文档接收动作使用测试替身，完整宿主链由统筹回归。

统筹构建后需运行以下文件。

| 测试文件 | 核对内容 |
| --- | --- |
| [tests/artifacts-module.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/artifacts-module.test.ts) | 成果登记、返回与固定版本读回 |
| [tests/context-onboarding.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/context-onboarding.test.ts) | SUP-11 的材料原件和正文，RAC-2253 的摘要成果 |
| [tests/mainline-place.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/mainline-place.test.ts) | 输出合同及实际任务安放动作 |
| [tests/mainline-items.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/mainline-items.test.ts) | 通过 `mainline.place` 移动任务后返回的事项引用 |
| [tests/automation-adoption.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/tests/automation-adoption.test.ts) | 并入的偏好用例及已有助理卡片采纳流程 |

## 存疑与范围边界

1. **文件导入器另有 500 限制，会影响上手导入。** 实测 251 个 📚 组成的标题通过动作输入合同，随后因占 502 个 UTF-16 单元，被文件导入实现以 `artifacts.document.input_invalid` 拒绝。这类标题以前在上手调用处被截短后可以导入。本次允许范围覆盖了成果登记和上手调用处，独立的文件导入合同与实现仍留给统筹决定。[文件导入合同:89](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/modules/artifacts/src/artifact-actions.ts:89) · [原件入口:197](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/modules/artifacts/src/artifact-document-import.ts:197) · [文本入口:225](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/modules/artifacts/src/artifact-document-import.ts:225) · [长度计算:284](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/modules/artifacts/src/artifact-document-import.ts:284)
2. **助理卡片另有一份记录。** `offers.ts` 对卡片建议标题和已采纳技能标题各有一处 200 单元校验。此次验证覆盖 `preferences.ts` 的读写，超长标题经过完整卡片流程的结果尚未验证。[offers.ts:41](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/horizontal/automation-recommender/src/offers.ts:41) · [同文件:52](/Users/yijun/code/molis-work/.claude/worktrees/113-a-1205/horizontal/automation-recommender/src/offers.ts:52)
