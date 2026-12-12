# Coding任务与保存 · 阅读底稿

## 原生 Coding 插件 · 任务输入、并发与跨设备

固定提交 `30d83bb6d8d9f54885dd7d20f3117787511968e1`。Host 与 Workbench 的生成目录分别从同一 `registration` 子导出接入 Coding，激活后由插件所有者构造数据库、路由、UI 和同步绑定。以下证据为生产代码和内存 SQLite 上的局部工程验证。没有调用模型或真实账户，也没有操作真实 Home；浏览器最终产品体验及用户验收均未验证。

8 个可复验的行为涉及两窗保存、正文大小、会话命名、同步恢复和跨插件显示。包内 294 个跟踪文件，本批通读 72 个、检索 16 个，其余不计覆盖。

### 混合保存返回冲突，部分草稿已写入数据库（P2）

工作台保存草稿时，会把本窗已选的下一轮设置一起送出（`src/browser/draft.ts:62–70`）。`src/routes-sessions.ts:233–251` 先单独提交输入正文；变更下一轮方式要到 `src/routes-sessions.ts:264–277` 的另一事务才检查原会话的时间和配置。实测 A 从同一初版提交新草稿和“评审”模式，等待其第一笔事务期间，另一窗完成改名；放行后，A 收到 `coding.session_busy`。再从同一 SQL 库读取，草稿已变成“新写的一段”、版本从 1 变为 2，模式仍未设置。失败响应未给出已保存草稿的版本回执。原有冲突保护确实挡住了旧模式，问题在于同一次请求已经提交部分结果。归属 Coding 编辑接口。草稿与下一轮设置共用成功／失败结果时，应在一个业务事务内检查与提交，或明确返回每部分的保存结果。最小测试保留相同交错，检查标题、配置、草稿、版本及客户端收到的回执。[tests/coding-subject-source.test.ts:7–54](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/tests/coding-subject-source.test.ts#L7) 已覆盖配置与时间戳同进退，本例增加同请求的草稿。

### 两个窗口各改一个字段，后一笔写入能撤销另一窗的问答草稿（P2）

[plugins/native/coding/src/routes-sessions.ts:233–251](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/coding/src/routes-sessions.ts#L233) 的 `coding.update-session` 在事务前调用 `codingInputPatch`。`src/inputs.ts:29–35` 先用当时读到的会话把请求未传的字段补齐；事务中的 `src/inputs.ts:49–60` 因而拿到两字段，把另一窗刚存的问答值写回旧版。实测同一初版中，A 只改任务草稿、B 只改问答，暂停 A 进入写事务，先让 B 成功提交，再放行 A。最终草稿为 A，问答由 B 的“已填写 B”退回“初稿”，版本却前进到 3。SQLite 事务本身重读最新状态、支持部分字段。一次性撤销回执确实保留 B 的整组输入，`src/browser/inputs.ts:44–79` 可写回；它无法自动拼合 A 与 B 两个独立变更。页面的单窗保存队列也不能覆盖两个调用者。归属 Coding 路由：事务前验证请求带上的字段，事务内按字段合并，沿用现有修订号。最小测试保留相同交错，同时检查最终两字段和同字段冲突的原有撤销行为。

### 合法会话标题可使整个项目的 Coding 同步区段无法通过所有者校验（P2）

[plugins/native/coding/src/run-inputs.ts:83–86](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/coding/src/run-inputs.ts#L83) 的 `filled` 允许完整标题，`src/routes-sessions.ts:177–182,250,277–280` 及 `src/store.ts:255–266,382–390` 负责创建、改名和落库。[tests/coding-session-title.test.ts:114–129](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/tests/coding-session-title.test.ts#L114) 已要求手写长标题保持完整。相同字段到 `src/session-replication.ts:16,28–45` 却受 `text(row.title,1000)` 限制，`src/session-replication.ts:85–89` 和 `src/sync-binding.ts:6–15` 将项目的 Coding 数据纳入同一区段。用两个真实 SQL 会话生成区段，标题 1000 字时校验成功，经生产路由改为 1001 字仍完整入库，同一区段随即报 `coding.sync_invalid`。这只证明普通内容快照被 Coding 所有者拒绝；未发起远端传输、未观察云端 UI。归属 Coding 同步定义：与本地非空标题合同一致，并为整个区段添加含另一正常会话的往返测试。

### 100001 个 ASCII 字符的本人草稿不能保存（P2）

[plugins/native/coding/src/inputs.ts:21–26](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/coding/src/inputs.ts#L21) 将编辑内容固定限制为 100000 个 UTF-16 单元；`src/routes-sessions.ts:233–251` 在落库之前抛 `coding.inputs_invalid`。普通草稿验证从 100000 个字母增加到 100001 个，后一笔获明确拒绝，SQL 仍为前一版本；这不是静默截断，浏览器本窗的暂存也不等于跨窗可读取。[specs/post-anticorruption-roadmap/reference/decisions.md:159](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/specs/post-anticorruption-roadmap/reference/decisions.md#L159) 要求过长原话按需材料化；[docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md:58](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#L58) 记录的同步缓冲 JSON 入口有 256 KiB 物理上限，此例序列化仍低于该值，也未触发模型调用。发起轮次和补充的路径另有同量级的硬限制（`src/run-inputs.ts:62,183–189`、`src/start-round.ts:225–229`），本例只验证草稿存取。归属 Coding 输入所有者，使用已有正文／材料契约保留完整原文，分开处理一次运行可加载的预算。最小测试以超过当前阈值且小于传输上限的 ASCII 正文检查保存、重读、正文末尾和提交的同一引用。

### 手写名称“新编码会话”会按界面语言替换，后续还可触发自动命名（P2）

`src/routes-sessions.ts:182` 仅保存一个标题字符串；`src/session-title.ts:3,13–19` 用该字符串等于“新编码会话”来判断未命名。用正式 PATCH 把现有会话明确命名为这五个字，SQL 确实保存原文；安装正式英文语言包后，生产展示函数却返回 `New coding session`。`src/session-naming.ts:39–50` 在已有本机执行时用同一相等条件请求起名，并在事务内按旧文字改名；`src/browser/main/select.ts:119–139` 也按它寻找能被“新建”复用的草稿。后两处属于代码确认的适用分支，本例未启动模型或最终 UI。普通手写名不等于该标记时会保留；修改期间改成其他名字的现有比较保护有效。归属 Coding 会话所有者，将“系统未命名”与“本人所填标题”存为不同结构化事实，工作台、呈现、自动起名、同步和新建复用都读这个字段。规则见决定 90、91 及插件 README 第 73 行。最小测试分别建立未命名与本人明确输入相同文字的会话，在中英文界面确认后者保存、展示、首轮跟随及新建复用的结果。

### 已恢复的轮次在历史页可读，但引用或检索正文只得到空闲状态（P2）

`src/session-replication.ts:35–39` 跨设备保留 SDK 派生历史，主动把本机 `runtime_session_id` 置空、状态改成 `idle`。`src/routes-timeline.ts:202,258–267` 允许历史页用 `src/saved-history-view.ts:6–10` 读取已存轮次。共享 `coding.subject.read` 只在有本机 Runtime 绑定时读轮次（`src/session-source.ts:37–53`），Search 同样用它读取完整条目（`src/route-actions.ts:118–132`）。系统检索规范明确期待 Coding 的任务与最近轮次摘要（[specs/archive/system-search/spec.md:53](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/specs/archive/system-search/spec.md#L53)）。本例造一份 SDK 官方构建且通过 owner 校验的普通已完成轮次，放入干净、未绑定本机执行的 SQL 会话；只读历史页得到“定位分页错位”和“已修正末页序号”。引用页得到且只得到“状态：idle”，没有后页，且 `truncated=false`。现有跨设备测试 [apps/sync-worker/coding.test.mjs:64–80](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/sync-worker/coding.test.mjs#L64) 也把此无本机绑定但有完整历史的形态作为正常结果，本次未重跑该跨端套件、真实 Search 索引或最终 UI。数据仍在。归属 Coding 的共享资料提供者：沿用已有只读 SDK 历史投影读最近轮次，保留归档／范围检查及来源归因，区分此前历史和本机运行，避免重建运行授权。回归应比较同一轮在冷端详情、引用和正文搜索的可见词；兼测无历史的真正空会话。

### 点“新建”会打开已有跨设备历史的会话（P2）

`src/browser/main/select.ts:115–145` 本想复用没人用过的空会话，判断时只查看本机 `runs`、文字草稿、角色、资料及 Goal。跨设备会话即使有历史，`src/routes-timeline.ts:202` 仍按契约返回 `runs: []`，原有轮次另放在 `saved_history`。只要会话为未命名、idle、无其他条件，点“新建”就会重用这段已有的对话。第六个隔离用例实际调用页面的 `create`，给它正式 SQL/SDK 已保存一轮的历史视图及按路由构造的响应。观测到唯一 HTTP 请求是 `GET /sessions/fixture?window=1`，随后调用 `host.openItem('coding', 'fixture', …)`，没有 POST 新会话。用例在 `openItem` 观测点截止；没有启动浏览器、发出下一轮或覆盖历史。修复归属 Coding 页面，复用时至少检查已经返回的 `saved_history.total`，并同使用过的会话判据一起测试；可先用真正空白会话对照验证复用依然工作。长历史的具体内容无须为了判空额外读取。该错误与共享引用正文遗漏是同一种正常冷端数据触发的两个独立读取路径。

### 关联 Goal 的缓存标题会阻止读取现在的名称（P2）

`src/goal-titles.ts:38–54` 的刷新在本次找到或此前缓存过全部目标时即可停止分页。随后针对缺失条目的按 id 读取也因已有缓存而跳过。`src/goal-context.ts:34–36` 每页 100 项，Goals 的 [plugins/native/goals/src/goal-event-application.ts:202–222](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/goals/src/goal-event-application.ts#L202) 按更新时间和 id 分页。因此，Coding 关闭期间目标被改名、随后有至少 100 条更近的目标，或从旧缓存重启时，Coding 能联系到 Goals 仍可能永远显示旧标签，直到这个目标重新进入第一页。已用生产 `codingGoalTitles` 与遵循 `goals.list`、`goals.contract.read` 合同的双页替身复验：旧标题成功持久化，两次刷新都只发出一次不带游标的 `goals.list`，最终仍显示“原名称”，第二页明确给出“新名称”。`src/session-observation.ts:15–22,67` 的目录、`src/session-source.ts:34–38` 的资料都消费这份缓存。[tests/coding-input-ports.test.ts:103–135](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/tests/coding-input-ports.test.ts#L103) 对 Goals 不可达时保留旧标题的要求应继续满足。归属 Coding 缓存：把“本次已核实”与“曾见过”分开，剩余所需 id 用现有 contract 读取；只有来源不可读才保留旧名。最小测试分别验证目标仍在第二页和真正不可读的结果。未调用真实 Goals 服务。

### 四项原则与已有保护

- **无硬编码。** 生产代码中的标题与草稿上限产生上述两个真实拒绝。宿主按字节限制同步 JSON、列表按页读取和界面缩略是不同的边界；现有分页目录测试覆盖超出固定页数的对象。
- **词表／自家文字读回。** 手写标题撞到系统文字会触发状态分支。相邻的 `src/rounds.ts` 用开轮时记录的结构化任务和来源区分继续、摘要和原话；已有长会话用例验证不从正文拆程序自己写的标题。
- **模型工具化。** 自动命名经 Host 的 `agent.draft-text`、注册的命名指令和结构化 `title`，无有效字段便不改名。原始任务不切第一句当标题。仅在“未命名”的识别条件上发现上述冲突，未实际调用模型。
- **本人输入保真。** 草稿拒存和保留上一版均已观察到，标题的 SQL 原件与英文呈现也有实测。定向回归同时验证续轮原任务、相同中文输入、摘要过预算说明、材料与完整正文的分工。未操作最终 App 或真实双机。

### 交叉检查

跨帧 composer 的清稿在 [packages/design-system/src/browser/composer-drafts.ts:65–68](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/packages/design-system/src/browser/composer-drafts.ts#L65) 先比较本窗提交快照的修订号。结合 Coding `clearIfUnchanged`，本批未把“收到上一轮回执必然抹去后来输入”列为缺陷。

### 模型文本的现状和既有计划

本包 `prompts/` 中 15 组默认中文和英文指令、`methods/` 中 4 组中英文技能均已逐份阅读。`src/roles.ts:9,125–198`、`src/prompts.ts:4–34`、`src/skills.ts:4–16` 都声明按语言读取两份正文。SDK 的 [packages/plugin-sdk/src/localized-markdown.ts:9–15](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/packages/plugin-sdk/src/localized-markdown.ts#L9) 打包默认正文和 `en` 副本；[packages/contracts/src/platform/model-prompts.ts:29–38](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/packages/contracts/src/platform/model-prompts.ts#L29) 对没有独立映射的语言返回默认正文。Host 的 [apps/local-host/src/agent-definitions/agent-definitions.ts:321–328](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/agent-definitions/agent-definitions.ts#L321) 使用个人改写或本次语言正文，选中技能的运行时也调用同一选择函数。此处能验证尚未统一到英文单份；这是已有决定 74 和 [specs/prompt-governance/spec.md:18](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/specs/prompt-governance/spec.md#L18) 的批 127 治理项，不能当成新发生的回归，更不能由此断言模型答错语言。文本本身写清了主持人、模型、工具、用户验收各自责任；其中历史摘要要求按材料语言，而起名和提交说明按本轮回复语言，二者的选择还取决于实际运行装配。没有调用模型测回复。

已追实际后台边界。激活后的 `src/observation-job.ts:9–32` 有两个五秒定时作业，一个读取 Coding 运行状态及等待，另一个在有权限时读关联 Goal。`src/session-observation.ts:18–29` 前者也会尝试刷新 Goal，空会话且无关联目标时 `src/goal-titles.ts:38–40` 会提前返回，无本机 Runtime 绑定也不调 Agent 状态；有历史绑定时同 Runtime 汇总一次。停用时作业信号取消定时器。本批没有实测空闲 CPU、下游实际被唤醒的项目数或双作业派发权限，因此没有把这些现象提升为已确认的跨项目唤醒故障。

### 工程验证与未核验的范围

在固定树根用 Node 24.15.0 执行 `node scripts/run-tests.mjs --jobs 1 --verbose <AUDIT_DIR>/验证/Coding会话保存.mjs tests/coding-store.test.ts tests/coding-long-session.test.ts`。最后一次定向运行中，8 项现况见证、9 项既有存储测试及 13 项长会话测试均通过。脚本调用生产路由处理器、所有者导出／校验器、SDK 正式词包与历史读取器；数据库使用项目夹具中的内存 SQLite。浏览器新建测试在 HTTP 与 shell 打开位置使用观测替身；Goal 跨页使用遵循公开合同的分页替身。测试通过说明观察到当前问题与既有保护，修复后须改为断言期望行为。没有运行 Full、真实设备、公网传输或模型调用。
