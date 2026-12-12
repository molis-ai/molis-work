# 系统审查复核与验证

## 复核范围

[报告 #3047](https://github.com/molis-ai/molis-work/pull/3047) 对应代码 `30d83bb6d8`。[逐项原文](https://github.com/molis-ai/molis-work/blob/55d0879d7f7a4ca034cb87c3dfce4a83f0a41b22/docs/reviews/system-audit-30d83bb6/逐项问题与验证.md) 的正文、复验和补充说明各按原行号登记。核对 #3081、#3124 和其他主线变更后，按 [本次范围](spec.md) 修复。集成基线为 `84de494a34`，含 #3121 的动作声明调整。

| 结论 | 记录数 | 含义 |
| --- | ---: | --- |
| 本次修复覆盖 | 483 | 涉及实现、测试、说明或几者的组合 |
| 主线已处理 | 196 | 已有落地，沿用当前实现 |
| 历史记录 | 27 | 旧版本的评审过程和复验结果 |
| 现状与原判断不同 | 9 | 现有代码或决定能排除原结论 |
| 说明项 | 1 | 第 190 行记录合同覆盖范围 |
| 外部依赖 | 8 | 见下表，受控归档和冻结样本保持原状 |
| 部分处理 | 3 | 见下表，保留上游限制和待验收场景 |

共 727 条，包含同一问题在不同轮次的记录。191 条涉及数量、时间或容量，与上表交叉统计。测试通过数单独记录。

## 仍需跟踪

| 原行号 | 交付边界与后续依据 |
| --- | --- |
| 170、1200 | Work 侧问卷不再按描述截短回答。上游仍声明长度，见 [输入限制第 ⑨ 项](../backlog/BL-decision-91-remaining-input-caps.md)。 |
| 338 | 已对齐固定组内的排序说明。[实际记忆取用及词包验收](../backlog/BL-audit3047-live-acceptance.md) 仍缺现场证据。 |
| 377、420、428 | 保留用户可调图片预算。已保护在途文件。[超量反馈、个人备注与归档来源](../backlog/BL-audit3047-prologue-delivery.md) 待上游交付。 |
| 551、1157、1159 | 订阅拉取已提示部分结果。[续读协议、外部时限与归档复建](../backlog/BL-audit3047-feed-provider.md) 由搜索服务跟进。 |
| 898 | [上游队列的长定时](../backlog/BL-prologue-queue-timer-overflow.md) 需在受控 SDK 处理。 |
| 949 | [账号样本覆盖](../backlog/BL-audit3047-account-samples.md) 需由合同维护者提供去重的组合。 |

## 取消上限与保留的保护

- 同步和工作流接受完整的有效声明。整包字节数、组合标识能否按协议写入、归属与字段合法性仍要检查。大批次可能增加处理时间与内存。
- 列表按游标继续取，项目和会话权限随读取重新核对。知识阅读回执随项目清理。工作记录取消每日上报额度，保留全库 64 MiB、默认 90 天和评测留存保护。
- 删除订阅源可一次交接 5,001 条引用。记录回收任务和解除引用同事务提交，在写锁内复查后才删除正文。仍有持有人时保留，回收失败可以重试。见 [S-98](../../docs/system/security-invariants/S-98.md)。
- Pages 的创建、编辑与导入保留 15,000,000 字节请求保护，其余普通写入仍为 1,000,000 字节。有评论时拒绝撤销创建，显式整页删除仍可用。读取表格按实际列号定位，保留演示文稿读取。
- 手工指定最近若干条、可调模型预算、上游协议、打包和解压容量继续生效。调用方明确选择的范围不扩展。

## 本地验证

Node 24.15.0、pnpm 11.9.0，使用隔离 Home 和合成数据。以下为分阶段验证，复核条数不代表测试数量。

- 在集成 #3121 之前，`node scripts/run-tests.mjs tests/partition-platform-services.test.ts tests/observation-shell-stages.test.ts tests/plugin-sync-foundation.test.ts` 通过 26、5、12 项。覆盖 5,001 条合法引用、末项非法时回滚、共享持有与重试重开、501 个待办事件、17 个主体及 1,001 个同步集合。
- 同阶段 `pages-actions` 和 `inbox-prepared-pages` 各通过 20 项。`pages-import` 首次 10/11，创建与更新的大文档测试仍断言旧 1 MB 限制，已改为保存、更新、重开读回和超限拒绝。
- 选测回归 83 项、运行器池 23 项和 Linux 探测 25 项通过。另用临时文件验证无用例、有效用例和明确跳过，以及 Linux 手动只选 macOS 文件时的非零退出。Server 同步布局检查通过 4 项，Worker 端完整回归还需 WASM 和 Miniflare。
- 集成后 `pnpm -r --no-bail --workspace-concurrency=3 run build` 通过，`node scripts/build-builtin-plugins.mjs` 生成 66 个内置插件，`pnpm lint:ci` 通过。独立命令与 T1 分开记录。

- 合入 #3121 后用上述产物重跑 `pages-import` 11/11，包含 1,001 份文档和大文档写入读回。`action-field-options` 4/4，`context-onboarding-sessions` 15/15，含跨 41 个会话、400 段历史、中途撤权及在末页取消。表格和演示文稿读取测试 `assistant-attachments-ooxml` 5/5。

完整 14 分片仅在远端运行。未接触日常 Home，未用真实供应商账户执行模型任务，未发布安装包。浏览器端、双机同步、发布包和本人场景的结论以实际执行结果为准。
