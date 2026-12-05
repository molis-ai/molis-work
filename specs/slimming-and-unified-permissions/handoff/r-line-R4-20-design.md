# R4-20 设计便条（流式文字先推后存、进度改追加写；S-09 余项）

现状（main a53c09a0e 核过）：D-62 没做——每条事件（含每个 `text-delta`）都要等这一跑整本账重写一次（读、全量序列化、加密、提交）才推给订阅者，一个字的延迟 = 一次全账写，总写量随事件数平方增长。S-09 的 zone 部分在 R4-02 里做了（待合）；剩下模型默认超时写死 60 秒。

## 一、前后差别（订阅者 / App 看到的）
- `text-delta` / `reasoning-delta`：改前要等所在快照落盘才推；改后当拍就推，不等盘。
- 边界事件（prompt / steer、tool-call、tool-result、command-receipt、usage、model-switched 等）与终态：不变，落盘后才推；`completed` 仍表示「已完成且已保存」。
- 重启后：改前 `readRunProgress` 与上一刻看到的完全相同；改后它是上一刻看到的前缀，最后一块流式文字可能没存（最多一块）。终态回放仍完整、与现场流逐条相同。
- 模型默认超时 60 → 180 秒（新可选 `config.model.timeoutMs`，连上与帧间静默两张表的缺省，不是整条流总时长）。

## 二、怎么做
- seq 就是事件在账里的下标，进缓冲那一刻定下；「合并块」= 一次写装多条事件，不拼文本，所以现场流与回放天然一致。
- 进度改成追加写：新增存储记录种类 `run-blocks`（加密正文，每块一行，CAS 新建），写入与「消费注入」仍在同一个事务里；停放 / 终态 / 恢复时把前缀并回头记录并删旧块；跑的过程中累计到一定量也并一次，恢复时读的块数有上限。已终态的 Run 格式完全不变，导出 / 分叉 / 回退 / 搜索都不动；清除会话连块一起清。
- **不改 Host 合同**：用现有的 `commitBatch` / `discard` / `list`，Node 与 Tauri 已对齐（不用 `host/log`：Node 的 log 是明文、Tauri 未实现、且不在同一事务里）。
- 崩在「推了还没存」之间：丢的最多是一块流式文字，没有外部副作用，不进对账态；App 以 `readRunProgress` / `replay` 为准重建显示。不加新事件、不加必填字段。

## 三、守着的底线与测试
- C-09（迟到帧不能改写已结束 / 已换代的 Run）：终态或封口后 `emit` 直接丢弃，进不了推送也进不了块。现有 `session-lifecycle`、`agent-control-settlement*.live`、`run-recovery.live`；新增「终态后再喂 delta 不推不写」。
- 确定性回放：改写「写挂起时不发布」那条为「挂起期间 delta 已推，`readRunProgress` 是已推的前缀，终态回放等于已推」；现有 `session-rewind.live`、`session-search.live`、迟到订阅者按账序。
- 取消、单一写主人、清除后零写入：写块挂起时取消→`cancelled`；清除与写块交错盘上不剩块；并回头记录后删块前崩溃读回无重复。
- 事件不带密钥：块的明文元数据只有会话 / 跑 / 起止号，正文加密。
- 写量：确定性计数断言 N 个 delta 的写入字节 ≤ 常数 × 终账字节。
- 真实证据：Node live 必跑；Tauri 有环境就跑，没有写明「未跑」。

## 四、出问题怎么看
- 持久水位：`readRunProgress(run).length` 是已存条数，现场条数减去它就是风险窗口（正常最多一块）。
- 缺口：块按起止号首尾相接，接不上就读到缺口为止并经现有 `onLedgerFailure` 报出（不新加错误码或事件）。
- 进度写失败：和现在一样，Run 以 `SESSION_LEDGER_COMMIT_FAILED` 失败、驱动取消。

## 五、对 Work
换包说明 A 为空；B：流式文字先推后存（崩溃后以 `readRunProgress` / `replay` 为准）、模型默认超时 60 → 180 秒；C：`config.model.timeoutMs`。会话模块合同「保存成功后才发布」要改成按边界类 / 流式类分开说——这是合同措辞变化，请统筹点头。
