# 方向审阅 · #2625（B2，`claude/b2-run-undo` @ `41edb2b6f2`）· 12-04

**结论：方向对，但有必须改的（1 条，与 #2624 交叉）。** 撤销用的是通用的动作声明机制：把 `declaredUndo` 和 `actionDotPathValue` 从 local-host 搬进合同（`packages/contracts/src/platform/action-undo.ts`），同时删掉 local-host 的 `action-undo.ts` 和 `assistant-jobs.ts` 里的 `pathValue`，三处点路径读法收成一份。Workflows 运行页的「撤销」用的就是被调动作主人自己声明的 `undo` 命令（`workflows.runs.undo-step`：先找到、复核，再调主人的撤销），平台没有为 Workflows 开私路，任何插件都能用同一个函数。插件报错词只从调用上下文取 reader（`plugin-route-operations.ts` 里的 `runningPluginText(platform, { plugin_id, install_id })`），不从返回内容里读身份，方向对。Schedule 报错改成按键三语，是插件自己的事。

## 必须改的

1. **「插件能用哪些文案键」与 #2624 各写一份**（详见 `direction-review-1204-2624.md` 必须改第 1 条）
   - 现在：`apps/local-host/src/ui-error-words.ts` 新增 `pluginRefusalWords`，自己判断「本插件前缀」；同一文件里还留着 `PLUGIN_BODY_TEXT_PREFIXES`，而 #2624 正在删它、改成 `isSharedRefusalTextKey`。
   - 长期形状：判断「能不能用这个键」只有一个函数（本前缀 或 共用拒绝句），动作门、场景门、路由出口共用；`pluginRefusalWords` 只负责用这个插件当前在跑的词条把键读出来。后合的那条改。

## 建议改的

- 动作服务那条出口（助理、MCP 调插件动作失败）还没接插件报错词，正文写的是「留作后续，要接时用同一个函数」。请与 #2624 一起确认：动作出口现在是靠宿主文案表读插件的键，还是读不到。如果现在就读得到，那路由出口不该另起一套 reader 读法；如果读不到，就在 113 内挂一项把两条出口收成一种读法，别留成「路由出口一套、动作出口一套」。
- `workflows.runs.undo-step` 的注释写「只有本人亲手点才撤」，**待核实**动作的受众/调用方限制是否真的只到本人（`write` 这组定义的 audiences）。如果助理或 MCP 也能调，注释要改；按 §5.9 撤销本来就不该强绑确认，放开也可以，但写法要和事实一致。
- `step.undone_at` 已有时拒为 `workflowsErrors.conflict`：这是防重复撤销，属于真实的状态核对，不是冗余确认，可以留。

## 看不清、需要写手说明的

- 正文写 merge main 之后没 build、没跑定向，新用例也没跑；Schedule 加了 35 个词条，要跑 `node scripts/audit-ui-copy.mjs` 和翻译门禁，确认没有孤儿词条。
- #2626 分支里也带着 Schedule 的提交（`ce5b876865`）：请 B2 写手确认两个分支的 Schedule 改动不重复、也不打架。
