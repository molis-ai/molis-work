# BL-goal-evidence-limits

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-goal-evidence-limits | 同批引用的命令是否应彼此计入“之后可能写过文件” | [第 24 批第 3 项](../post-anticorruption-roadmap/reference/batches/24.md#batch-24-item-3)；[决定 35](../post-anticorruption-roadmap/reference/decisions.md#decision-35) | 待你决定 | 证据分档已取消，但 co-cited 豁免仍影响 changed_after 事实，不能仅因去分档就删。 | 无 | 低 | E 轨、C2 |

2026-12-09 逐项复核，代码基线 `45e1e46db8fc57be5281fb2581cf5ca032e6caaf`。以下为待修复或待决定内容，不代表本次已实现；删除的旧子项见[清理记录](../../docs/backlog-removed.md)。

只保留原⑩中的 co-cited 语义问题。`horizontal/agent-host/src/recovery-actions.ts:64-72` 对所有被一起引用的 call_id 跳过写入检查；`tests/security-invariants-agent-evidence.test.ts:120-121` 明确固定两条一起引用得到 [false,false]、只引用第一条得到 true。因而第二条即使可能写文件，只要也被引用，第一条仍报“之后未改变”。本次只读核对，未执行测试。

这不是恢复已删除的 machine_checked/peer_reviewed 分档。当前 `modules/acceptance/src/service.ts:50-58` 仍把 changed_after 转为 wrong_object，故该事实仍有消费者。决定35③要求“出处和先后”；现有实现把一组引用都当作检查自身，不能用命令正文关键词猜哪条只读。

待决定：保留“一组引用都算检查自身”的语义，还是后续引用命令也按可能写入计入，要求最后的检查重新覆盖结果？若保留，明确说明 changed_after 只排除未引用活动，不宣称证明内容没变；若收紧，改 recovery-actions.ts、该事实合同/说明及 agent-evidence 与 acceptance 定向用例。后台命令/子任务的现有保守判定保留。
