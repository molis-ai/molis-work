# R4-04 设计便条（同轮并发、不连坐、头尾截断、窗口图；T-04 / D-63 / T-05）

现状（main a53c09a0e 核过，三项都没做）：`invokeAll` 超 4 个直接抛 `TOOL_PARALLEL_LIMIT`、一波失败后面全 `TOOL_NOT_DISPATCHED`；循环不用 `invokeAll`，流结束后逐条等，只有「只读且幂等」的前缀会提前开跑；观察截断只留开头、按字节硬切会出乱码；窗口图只认 PNG，超 4 MB 或非 PNG 整轮停；`run-script` 结果超 32768 字抛错、已发生的调用回执全丢。

## 一、并发规则（tool 模块一处定义，循环 / invokeAll / 提前开跑共用）
- 可并发：只读、幂等、允许提前开跑的工具（就是现在提前开跑那条判据）。主会话建议只上这一种；「已自动放行、声明了锁键的写」也并发是可选的第二步，风险更大，建议不做。
- 其余（要问人的、执行命令、写、提问、派活）都是屏障：独占、按模型原序。读与写之间永远是屏障。
- 池宽：新可选 `config.tool.maxParallel`，默认引用 tool 模块的 4（含义从「一轮最多几个」改为「同时在飞几个」），设 1 即与今天逐字相同。
- 顺序确定：开跑前按原序过名单、停写、计次；结果按原序消费、发 `tool-result`、写历史——与谁先完成无关。
- 停写 / 取消 / 撤权：停写的权威仍是效果链派出前那一道；取消后未开跑的不再起，在飞的读结果丢弃，在飞的写等真实回执。
- 一条失败不连坐：`invokeAll` 不再抛 `TOOL_PARALLEL_LIMIT`、不再产生 `TOOL_NOT_DISPATCHED`（错误码保留在联合类型里，只是不再抛）。

## 二、逐项：前后差别 / 守着的底线测试 / 出问题怎么看
- T-04 / D-63：模型一轮发多个读，今天逐个等，改后最多 4 个同时飞，结果与顺序一字不变；调 `invokeAll` 的人 9 个请求不再报错。守着：停写与对账（`subagent-uncertain-effects(.live)`、`agent-control-settlement(.live)`）、撤权取消栅栏（`permission-revocation(.live)`、`effect-dispatch-cancellation.live`、`host-dispatch-fence.live`）、预算与名单（`agent-streaming-tools`、`loop-budget-repair`、`agent-tool-name-repair`）、审批顺序（`approval-lands`、`approval-attribution`）、锁分波（`tool-waves`）。新增 10 条测试（乱序完成仍按原序、读写读屏障、maxToolCalls 遇并发、批中停写 / 撤权 / 对账、池宽 1 与今天逐字相同、真实 Host smoke）。看得出来：`tool-result` 可选 `group?`（第几个并发段），每条自带结果码，池宽被夹记开发期诊断。
- T-05：观察超限改为「头一半 + 省略 N 行 + 尾一半」，按 UTF-8 字符边界切，全文照旧进资源（模型看得到构建日志末尾的报错）；窗口图认 PNG / JPEG / WebP，超 4 MB 或认不出不停这一轮、只发文字并说明原因；`run-script` 结果过长不再抛错，回执全保留、结果头尾截断（模型不会因「失败」重做已做过的写）。守着：底线 #5（截断后仍是不可信数据、筛查照跑）、L5（4 MB 单图上限保留）、底线 #3（已发生的不重做）。看得出来：`tool-result` 可选 `truncated?`，`CodeRun` 可选 `resultTruncated?`，窗口图降级记开发期诊断（原因，不带字节）。

## 三、对 Work 的影响（要统筹定）
1. 模型消息里 `image.mediaType` 从字面量 `"image/png"` 放宽为三选一：公开快照会变；只读这个字段且穷举的代码要多一支。
2. 头尾截断后，断言「观察里没有末尾那行」的测试会变：Work 有一条这样的测试断言要改成「首尾都在」（只改测试，不改产品代码）。
其余只增可选字段 / 可选入参，不删导出、不改错误码。
