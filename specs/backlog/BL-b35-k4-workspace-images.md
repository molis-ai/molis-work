# BL-b35-k4-workspace-images

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b35-k4-workspace-images | K-4：Coding 自己去看工作区里的图。SDK 的 `read-image` 只回一行文字，模型看不到图；第 35 批只做到「人贴进来的图模型能看」。用户 2026-12-09 定：直接在 Prologue 里开发，让 `read-image` 交回图片本身；Work 一侧换包按 vendor 红线另行先问 | [第 35 批](../post-anticorruption-roadmap/reference/batches/35.md#batch-35-record)；PR [#2123](https://github.com/molis-ai/molis-work/pull/2123)（待核项 K-4）；用户 2026-12-09 定 | 明确后续做 | Prologue 上游正在开发；Work 换包要单独问用户 | Prologue 上游 `read-image`；换包 | 中 | Prologue 上游开发；Work 换包与接入 B／Coding（执行会话待分配） |
