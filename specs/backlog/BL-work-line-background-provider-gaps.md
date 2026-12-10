# BL-work-line-background-provider-gaps

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-work-line-background-provider-gaps | 后台任务总表是否自动呈现平台 background.jobs | 第 32 批 #2093 合后独立审计（`docs/reviews/platform-capability-audit-2026-11-14.md` 第 3 项、32.md 第 3 项与收尾检查） | 待你决定 | Alchemist 已删除；现行后台任务由插件自己报，平台作业尚未自动映射。 | 无 | 中 | 助理、Alchemist 与宿主 |

2026-12-09 逐项复核，代码基线 `45e1e46db8fc57be5281fb2581cf5ca032e6caaf`。以下为待修复或待决定内容，不代表本次已实现；删除的旧子项见[清理记录](../../docs/backlog-removed.md)。

当前 `horizontal/mainline/src/index.ts:155` 读取通用 background.tasks provider；已接 Coding（home-background.ts:17）、Images（background.ts:13）和助理/Character（assistant-line-actions.ts:38）。`services.background.start` 创建的作业没有自动进入此表；Feed/Schedule 的 runs 概览只报错过的一次，不等于全部正在运行的任务。

待决定：要平台把每个 background.jobs 自动列出来，还是各插件按已有合同自行报任务？前者需明确作业标题、进度、停止与消失时机，再改宿主 background 服务和通用合同；后者保留现行机制，只把第32批和能力审计的“已接范围”措辞改准。建议后者，不由平台猜插件任务语义。

原负责人中的 Alchemist 已退役，其历史责任记录保留；后续执行归助理与宿主，具体会话待分配。
