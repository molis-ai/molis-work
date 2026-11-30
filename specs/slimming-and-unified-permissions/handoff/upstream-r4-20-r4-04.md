# C 线：上游热点 R4-20、R4-04 在 Work 侧的现状（草稿，低优先级）

2026-11-30，C 线在 #2394 头（826fb31bf1）上逐处看了代码。跟换包清单放在一起，等统筹转交。**只读结论，没有改任何代码，也没碰 `vendor/prologue-sdk/`。**

## R4-20：流式增量与超时

### 1. Work 是否把 `text-delta` / `reasoning-delta` 当成已保存的事实

**结论：有 3 处会把增量拼起来，然后存下或据此做决定。另有 4 处只做预览或显示。**

这 3 处里，一律没有在 `retry-waiting` 时清掉已拼的部分。所以如果上游在「请求已派出、已吐出一部分字」之后再重试（`reason: "unavailable"`），前一次没说完的字会留在拼接结果里。

**会存下，或据此决定的：**

| 位置 | 做什么 | 影响 |
| --- | --- | --- |
| `horizontal/agent-host/src/adapters/prologue-run-observation.ts:94-95`、`63-67` | `reply`、`reasoning` 由增量拼起来，遇到 `prompt` / `tool-call` / 结束时写成一条 `agent.reply` 工作记录（存库） | 工作记录里的「模型说了什么」= 增量之和。上游如果改成「以最终消息为准、增量只作预览」，这里要改读最终文本 |
| `horizontal/agent-host/src/adapters/plugin-builder.ts:160` → `horizontal/plugin-studio/src/agent-workflow.ts:253、559` | `record.output += text`，跑完后 `accept(record.output)` 解析成设计答卷或评审结论，再存下 | 创作台的设计结果直接取增量之和 |
| `horizontal/agent-host/src/adapters/prologue-compaction.ts:121-124` | 上下文整理的输出由增量拼成（64 KiB 上限），整理结果再交回 SDK | 同上 |
| `horizontal/agent-host/src/adapters/announce-guard.ts:113` | `facts.said` 取增量末尾 4000 字，用来判「只说了要做、没调用工具」，进而续做一次或记失败（`prologue-run-store.ts:235-238`） | 不存库，但**据此触发动作**（续做）。前一次没说完的字也会算进「说过」 |

**只做预览或显示，不当事实：**
- `apps/local-host/src/plugin-model-service.ts:82`、`plugin-route-stream.ts:27`：把增量转给插件页面做预览。
- `plugins/native/lingguang/src/actions.ts:142-147`：注释写明「只存核对后的回复」，存的是 `completeText` 的最终返回值。
- `horizontal/agent-host/src/adapters/prologue-stream.ts:561/576`、`prologue-run-store.ts:244`：投影成界面上的流式文字，`publish(..., true, isDelta)` 只是推送节流。
- `prologue-saved-history.ts:22-24`：读 SDK 自己存的事件来展示，Work 不另存。

**建议（等上游定了再做，不在换包前动）：**
- 如果上游 R4-20 定为「增量只是预览，最终文本在 `completed` 或单独的消息事件里」，就把上面 3 处的拼接改为读最终文本。`announce-guard` 改用同一份最终文本。
- 如果上游不改语义，至少在 `retry-waiting` 时把本次调用已拼的部分丢掉。

### 2. Work 有没有传自己的模型超时，或显示「60 秒」提示

**传了自己的超时，没有 60 秒提示。**

各处超时：
- **Agent 一轮：** `prologue-run.ts:474`，`budget.max_duration_ms ?? 180_000`。注释写明：SDK 默认 60 秒，会切断推理模型的首字节，所以改成 180 秒。
- **创作台：** `plugin-builder.ts:31`，设计 600 秒，编码 300 秒。
- **插件调模型：** `packages/contracts/src/platform/plugin-model.ts:11-12`，默认 120 秒，最多 600 秒，经 `plugin-model-service.ts:80` 传下去。
- **其他推理：** `prologue-inference.ts:46/76/107`，用调用方的 `timeout_ms`。
- **后台 Agent：** `plugin-agent-service.ts:49`，600 秒。
- 写后检查 10 秒、停止钩子另有常量，与模型等待无关。

界面上找到的两处「60 秒 / 1 分钟」，都与模型等待无关：
- `settings-models.ts:102`：服务方限流后，1 分钟后再查一次；
- `write-checkers-section`：检查器超时，可设 1 到 60 秒。

**所以：** 上游如果改默认超时或改「首字节 / 字间」计时口径，Work 每处都显式传了值，不靠 SDK 默认。只需确认上游 `timeoutMs` 的含义不变（注释写的是「回答前等多久、各段之间停多久」）。

## R4-04：只读工具与并发

### 1. 只读工具的执行器是否假定「一个会话同时只跑一个工具」

**结论：没有影响安全或结果的单并发假定。**

`prologue-action-gateway.ts` 每次调用都有自己的：
- `AbortController`（第 206-209 行）；
- 截止时间（第 210 行）；
- 输入。

一轮内共享的只有 `known`、`offered` 两个集合（第 406-408 行），作用是：
- 记「这一轮见过哪些能力」；
- 只影响找不到时报错的措辞（`notOffered`，第 120-128 行：「不再提供」还是「从没找到过」）。

**唯一的小毛病：** 如果模型在同一批里并发调「查找」和「读取」，而读取先跑完，报错措辞可能把「刚找到」说成「从没找到过」。不影响授权，也不影响是否执行。

`prologue-surfaces.ts:116/184` 按会话记一个 `run`，那是「一个会话同时一轮」，不是「一轮同时一个工具」。

### 2. 哪个测试断言「观测里没有日志的最后一行」

**没找到。** 搜了：
- 测试里所有含 `last line` / `最后一行` / `lastLine` / `last_line` 的文件；
- 含 `unterminated` / `partial line` / `半行` 的文件。

命中的都与这一点无关：
- `shelf-coding-results-platform` 是正文样例；
- `action-call-log` 是调用记录重写最后一行；
- `code-incremental` 是代码块按最后一行着色；
- `work-line-shell` 是事项线刷新显示最后一行；
- `writer-integration-conflict` 是 Git 冲突样例；
- `action-result` 的 `"/{unterminated"` 是链接模板。

如果上游 R4-04 指的是工具结果里尾部半行日志被截掉，Work 侧没有测试锁定这一行为。需要上游给出具体用例名，我再对照。

### 3. `image.mediaType` 白名单比较是否要改

**不用改。** 两处都是拿 SDK 给的 `mediaType` 与规范小写形式精确比较：
- `prologue-images.ts:31`，用合同里的 `CONVERSATION_ATTACHMENT_IMAGE_TYPES`；
- `prologue-inference-materials.ts:29`，手写同样四个：png、jpeg、gif、webp。

SDK 按内容嗅探，返回的是规范形式。即便上游以后带参数或改大小写，结果也是拒绝（安全一侧），不会误放。

**小建议（非 R4，可并入后续清理）：** `prologue-inference-materials.ts:29` 改用同一个合同常量，免得两份名单走样。
