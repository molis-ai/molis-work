# BL-retained-key-tables-typed

分组：7. 平台与架构 / 已装插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-retained-key-tables-typed | 卸载结果的 `retained[].kind` / `reason` 在工作台由两张键表翻成文案：`KEPT`（kind → 「留下了什么」的文案键）与 `WHY`（reason → 「为什么留下」的文案键）。两张表写在页面脚本 `PLUGIN_TRUST_SETTINGS_CLIENT_SCRIPT`（`apps/workbench/src/settings-plugins.ts`，`String.raw` 模板）里，加不了 `satisfies Record<PluginRetainedKind / PluginRetainedReason, …>`，合同新增取值时漏补不会编译失败，只会在界面上显示空文案。同文件的 `PLUGIN_RETAINED_ICONS` 已在 TS 一侧带 `satisfies`，并经 `project-settings-pages.ts` 的 `renderPluginTrustSettings({ kinds })` 交给页面。做法：把 `KEPT` / `WHY` 搬到 TS 一侧，写成 `satisfies Record<PluginRetainedKind, string>` / `Record<PluginRetainedReason, string>`（取值来自合同的 `PLUGIN_RETAINED_KINDS` / `PLUGIN_RETAINED_REASONS`），按 `kinds` 同样的通路交给页面脚本，再删掉脚本里的两张表。只改数据通路，不改文案与界面；键名不变，三语词条不用动，在 `tests/ui-resources.test.ts` 与设置页插件分区的现有用例里核对。 | 第 113 批 C 线合审 #2472 第 3 条后半；前半（合同取值数组、schema enum 展开）已在 #2472 做完 | 明确后续做 | 要改页面脚本的数据通路，不属于 #2472 那条合同改动 | #2472 合入（取值数组） | 低 | U 线／工作台设置页 |
