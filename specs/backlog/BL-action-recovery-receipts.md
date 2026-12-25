# BL-action-recovery-receipts

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-action-recovery-receipts | P1 工具失败时把错误码、类别和有依据的恢复方式随同一次调用交给模型、助理过程和评测 | [123-6 拒绝与跨场景实测](../post-anticorruption-roadmap/reference/batches/123.md#batch-123-6-acceptance) | 已知缺口 | 读取被拒后模型曾建议打开未经证实的设置，失败路径丢失已有恢复信息 | 复用动作错误合同及平台登记的恢复入口，先于 BL-action-preconditions | 高 | C 轨 AI 运行时与 A 轨助理，执行会话待分配 |

验收覆盖普通拒绝、可重连、缺少模型、结果未知和多次并发调用。无依据时明确没有已知恢复方式，不推断设置入口。结果未知先查结果，不自动重试。不解析报错文案，不扩大模型可见的诊断范围。

另一处实测（[125-5](../post-anticorruption-roadmap/reference/batches/125.md#batch-125-item-5-delivery)）：助理往日历加事项，参数不合要求，日历说得出哪里不对，模型只收到 `jelly.invalid: invalid`，于是原样重试了几遍。插件自己说的原因也要到得了模型。
