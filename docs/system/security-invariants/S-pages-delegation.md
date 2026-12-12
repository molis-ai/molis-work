# S-pages-delegation

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-pages-delegation | Pages 修改内容的委托不覆盖移动、关联、发布或删除；非空 Goal 和省略发布目标不能进入对象自动范围。发布按文档此刻的内容固定；明确给出的 Goal 只写在文档上，没给出的保留原关联，固定的内容不带本机的 Goal 与文档编号；已固定的版本不被替换。名称批量读取只含当前项目元数据，拒绝无权限、跨项目调用与超限；已删除／他项目对象不泄露标题或正文。此处证明声明、匹配与业务 owner 拒绝；运行时消费与委托匹配接线见 [S-delegation-actions](S-delegation-actions.md) 与 [S-work-delegations](S-work-delegations.md)。 | `plugins/native/pages/src/delegation.ts`；`plugins/native/pages/src/presentation.ts`；`plugins/native/pages/src/store.ts` | `tests/security-invariants-pages-delegation.test.ts`「APR-07/08: Pages declares real effects」「APR-08: delegation names use strict text references」「APR-08: Pages presentation reads names once」「APR-07/08: a pin preserves the current Goal unless explicitly cleared and keeps local IDs out of fixed content」「APR-07/08: actual Pages writes still reject wrong targets」 | — |

Pages 间接发布、历史恢复与 Goals 两项外层固定动作明确拒绝可复用自动委托。`confirmation-only` 不能降为未声明或完整参数授权；SDK 提取的拒绝与 Pages 原人工路径保持可用由同文件「APR-07/08: indirect publication and historical restoration require confirmation」证明，运行时授权入口接线见 [S-delegation-actions](S-delegation-actions.md) 与 [S-work-delegations](S-work-delegations.md)。
