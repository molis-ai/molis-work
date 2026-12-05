# BL-judgment-rules-step-bar-narrow

分组：9. 平台小项与工程流程 / 翻译与界面用词

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-judgment-rules-step-bar-narrow | 判断规则编辑页的步骤条（`apps/workbench/src/judgment-rules/ui.ts` 的 `functions-steps`，样式在 `judgment-rules/styles.ts`）在 375 px 宽、英文界面下三格等分，第二格「Judgment rule」折成两行，和另外两格高低不齐。main 上就是这样（前两格文字没变），不是 D-16 带来的。要在窄宽时改成只显示当前一步的名字、其余只留序号，或换更短的词，三语一起看 | [#2600](https://github.com/molis-ai/molis-work/pull/2600) 界面评审第 3 条 | 明确后续做 | 和 D-16 的保存语义无关，单独改一处样式与词条更好评审 | 无 | 低 | A 线 |
