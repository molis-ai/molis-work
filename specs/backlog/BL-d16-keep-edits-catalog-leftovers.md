# BL-d16-keep-edits-catalog-leftovers

分组：9. 平台小项与工程流程 / 翻译与界面用词

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-d16-keep-edits-catalog-leftovers | 判断规则改为保存即生效（D-16）后，组件板 `packages/design-system/src/primitives/catalog-keep-edits.ts` 与 `browser/catalog-keep-edits.ts` 的「提醒带动作」「留下的内容」两组标本还在用判断规则的旧场景（「规则在别处改过」「发布第 1 版」「发布前看一眼」）。部件本身（`renderAlert`、SDK 公开的 `renderKept`）仍有别处在用，要换成中性示例文案，并删掉只剩组件板在用的工作台词条（`workbench.client-keep.*`、`workbench.ui.rule-changed-*`、`workbench.client-records.publish-first-version`、`workbench.ui.take-look-before-publish` 等，以 `node scripts/audit-ui-copy.mjs` 与翻译门禁为准） | [#2600](https://github.com/molis-ai/molis-work/pull/2600) 评审建议 S4 | 明确后续做 | 动设计系统共用标本要另跑 `pnpm visual:compare`，不和 D-16 的语义改动混在一个 PR | #2600 合入 | 低 | A 线 |
