# BL-listbox-multiselect-sdk

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-listbox-multiselect-sdk | 评估把可多选列表框和「等动效结束」收进 SDK。可多选列表框指 `role="listbox"` + `aria-multiselectable`，支持 Space、Shift 连选、⌘/Ctrl 加选、⌘A、Esc，行内按钮用 → 进入，现有两份：`plugins/native/todo/src/browser/select.ts`、`plugins/native/inbox/src/browser/select.ts`。「等动效结束」的 `settled()` 也有两份：`plugins/native/feed/src/browser/stage.ts`、`plugins/native/inbox/src/browser/handle.ts` | [第 91B-2 批收尾检查](../post-anticorruption-roadmap/reference/batches/91b.md#batch-91b-item-2-closeout) | 未实现 | 91B-2 约定插件 PR 不改 SDK，各插件先在自己目录里写 | 91B-3 的 Jelly、Cognia、Pages 写多选之前评估；91B-4 之前定 | 中 | 插件线 |
