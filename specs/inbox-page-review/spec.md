# 收件箱页面复核

草稿 #4518 在 `72f087da1b` 的复核。沿用 `specs/product-experience-polish/spec.md` 中 UXP-09 和 UXP-21 的处置、撤销和多选规则。

## 事项更新与处理回执

收件箱按本人看到的版本处理事项。来源在此期间更新时，`attention.setStatus` 可能返回更新后的待处理事项。页面原来一律按按钮目标报成功、自动打开下一条，并把返回的新版本用于撤销。撤销写入成功后若刷新失败，页面也会保留原状态。

列表、详情、批量及撤销都以 `inbox.entry.status` 的回执为准。只对当前所见版本实际生效的处理自动推进和提供撤销。新版本由页面重新读取，提示查看变动，未成功处理的可见事项保留选择。回读失败时，已生效的状态仍反映在列表、计数和详情，撤销只作用于原来成功的版本。保留用户后来选择的事项。沿用原有中英日文案与提示方式。

只改收件箱页面。保持本人处理和来源更新的优先关系、原消息、重新打开的准入条件、权限、模型调用和操作合同不变。

## 验收

1. **IPRV-01** 运行 `pnpm --filter @molis-ai/molis-work-plugin-inbox run build` 和 `node scripts/run-tests.mjs --fail-on-all-skipped tests/inbox-client-selection.test.ts`。用编译后的页面交错模拟原事项更新、批量部分成功与失败重试、撤销后读失败和切换当前项。核对发送版本、撤销范围、列表和按钮、选中项、计数与三语提示。浏览器流程由 CI 运行 `tests/inbox.e2e.test.ts`。
