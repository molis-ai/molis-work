# Memory

An edit takes effect in one call. Batch changes, scope clears and session clears retain the first selection under the caller's operation ID for recovery. Reversible edits return a change ID for the platform undo toast. Forgetting erases the selected records and their history.


**白话：** 记住用户明确要求保留的偏好、约定和事实，在助理、Agent 和界面做事时按情境带出来，并让用户看得见、撤得回。它不替插件决定业务结果，也不保存第二份正文。

**类别：** 平台产品服务（[系统架构 §3](../system/ARCHITECTURE.md)），不是技术性的横向运行服务。哪些内容可以记、怎样从工作里提出建议、召回时先带哪些，是跨插件的产品策略；这类策略可以放在这里，但记忆不拥有任何插件或 Module 的业务事实：业务对象的事实永远向所有者读取，记忆只记「用户想让系统记住什么」。位置暂不变动，仍在 `horizontal/memory`。

**首期策略接入（P0 已随 #2020 合入，收官项持续推进）：** [现役 spec](../../specs/prologue-memory-strategy/spec.md) 是新方案的范围与验收来源，[包合同](../../horizontal/memory/README.md#首期策略接入合同) 定义本包边界。M1/M2/B4/A4-M 已落地，Agent Host 已接线 `memory-extractor` 槽（`horizontal/agent-host/src/adapters/prologue-node-port.ts`），收官项（BL-1071–1077）仍在 spec 中跟踪。Molis 声明场景、类型、生命周期、使用方读写矩阵和产品批准政策；Prologue 执行共同的候选、写入、状态、异步召回、token 预算和最终使用回执。分类不是授权，Coding 与助理也不是两个记忆库。

现有管理入口、恢复/导入、历史/撤销、配对/维护和项目删除一起接到新门，不能只切换 Agent 的读取入口。不以「没有保存设置」判断为新用户，不把未知场景默认放到 common。P0 不搬历史正文、不换 `molis.memory` 信封。SDK 由 Agent Host 单一适配入口采用可追溯构建包，SDK 源码存在某项能力不等于本产品已消费。

单值纠正保持同一个 memory_id，以领域版本条件更新，历史与撤销仍沿用该身份。session 记忆绑定可信逻辑 Session：归档时暂停、取消归档只在原期限内恢复、purge 永久结束；单轮完成和退出进程不会结束会话，任何恢复或读取都不自动延长到期时间。

格式采用须遵守 [合同变更流程](../system/CONTRACT-CHANGES.md)：开发前阶段所有持久化库与文件采用幂等 `CREATE TABLE IF NOT EXISTS`（零升级段、零兼容读取、无运行期 `user_version` 拒开），Memory 旁表统一收口至 `<Home>/home/home.db`（`MEMORY_LEDGER_HOME_TABLES`），严守 `C-11` 空间归属、`C-03` 路径防链接与 `C-12` 独占写锁；失败保持拒写或只读排障，不静默退回旧写路径，不从旧快照恢复用户后来已遗忘的内容。

**提供：**

- `system.memory` 在 `apps/local-host/src/memory/memory-host.ts` 登记动作。召回、列表、写入、历史、候选、最近变动、偏好、维护及导入导出的受众见 `packages/contracts/src/services/memory.ts`。宿主从可信调用上下文识别调用者。本人可经 `memory.change` 编辑、经 `memory.changes.undo` 撤销可逆编辑，批量停用使用 `memory.batch.change`。这三个动作只向本人开放；宿主逐条核对 `asset:edit:memory:<id>`，按原收据定位撤销目标。历史记录实际执行者，另记撤销人。助理可以依据本人原话新建记忆，替换指定旧记忆需本人认可。插件私有保存只能改本插件命名空间的记忆。本人在工作台永久遗忘所选内容、清空空间或清除会话时确认一次，随后分别调用 `memory.remove`、批量命令的 `remove`、`memory.scope.clear` 或 `memory.session.clear`。重试使用原操作 ID。`memory.operations.list` 供本人找回未完成操作。召回面向界面、Agent、工作流与 MCP，列表和新写入面向界面与 Agent。这三个动作均声明 `plugin: false`。外部 MCP 客户端在本人授权 `memory.recall` 后默认只读项目记忆，读取个人记忆需另行开启。召回范围见 `tests/memory-mcp.test.ts`。[调用链 §8](../system/CALL-CHAINS.md)
- 开关与使用方权限：个人范围和每个项目各有一组开关（允许记住、自动记住低风险内容、从工作里提建议、从界面操作里学习），角色记忆沿用所在项目的开关；每个使用方（助理、Agent、界面、插件、MCP）单独开关，插件还可以逐个设置能读哪些类别；MCP 默认读不到个人记忆。
- 确定性写入门与 `memory.erase` 抹除工具：写入门校验开关、真实厂商密钥硬格式（`HARD_SECRET_PATTERNS`，守 `C-02`）、像指令的文字、范围、重复与冲突及自动写入决定表，**严禁按泛化「秘密形状」正则（如 `/password|token|secret/i`）拒存正常记忆**；模型只提议不批准。面向用户主动撤回/清理敏感片段，提供 `memory.erase` 工具——仅对**本人直接对话轮次**中的助理开放（宿主自起轮次与委托子任务不获此工具），按用户请求另存脱敏副本并物理清除旧记录及其历史与索引。
- 记作「你说过」（来源 `said`）：你有没有要求记住，由模型理解（任何说法、任何语言，「记住：…」「帮我记一下…」「remember that…」「覚えて…」都行，决定 90）；是不是你的原话，由程序核对：要记的内容必须一字不差地出现在你发的某一条消息里（只容许大小写、全角半角、空格、引号样式和最后一个句号的差别，不做 Unicode 归一化），记下来的是那整条消息本身，连同你要求记住的那句话，不会只截其中一段，所以消息里的否定、例外和数字不会被丢掉。直接记住的会出现在最近变动里，可以一键撤销。你的消息里说了「不要记」，这条什么都不记。改写、拼接或在你的消息里找不到的，只作为建议等你认可；同样的话出现在两条意思不同的消息里（比如一次说了、一次说不要），也只作为建议。只有你自己打的消息才是你的原话：定时安排拼出的一轮、助理给子任务写的话、页面自己写的话（浏览器交还的那一句、请助理重新准备卡片的那一句、插件页替你发出的交办）写入时就标了出处，不算；经 `memory.write` 动作调用的 Agent（Coding 会话、插件里的 Agent）宿主没有保存你对它说的话，没法核对，它写的一律只是建议（细则与理由见 [horizontal/memory/README.md](../../horizontal/memory/README.md)）。
- 召回编排：按使用方的权限取范围与类别，过滤停用、过期和不适用的条目，打分、按条数与字数预算取用。
- 使用回执：每次召回记下用上的和因预算或上限没带上的，设置里显示「最近用于」。
- 待认可的建议（候选）：同样的话只提一次，每项工作最多 3 条，14 天过期；用户认可后才变成记忆。
- 最近变动与撤销：自动写入、替换、停用都可撤销，只有本人能撤。
- 项目被删除时清掉该项目及其角色的记忆（`purgeProjectMemories`，Host 在 `apps/local-host/src/memory/memory-host.ts` 里把它登记为删除收据里的一步）：存储里的条目与候选、旁表里与之相关的一切；Agent 运行环境只有执行进程会为这一步启动，别的入口把这一步留给它。
- 界面信号计数：情境动作被接受、忽略、改写、撤销的次数（只记动作和标题，不记内容）。单次事件不会形成记忆；次数和不同场合都过了门槛，才提出一条待认可的建议。

**技术状态：** 旁表统一位于 `<Home>/home/home.db`（`MEMORY_LEDGER_HOME_TABLES`，建表代码在 `packages/storage/src/adapters/memory-ledger.ts`）：历史版本、候选、最近变动、开关、界面信号、使用记录、所有者标题、配对和标记。记忆正文、版本号、墓碑和作用域隔离在 Prologue Memory，经 `horizontal/agent-host` 的适配器访问；旁表只在条目存在时保留某个旧版本的文字，条目删除时一并清掉。

**不拥有：** 记忆正文与版本（Prologue Memory）；模型调用和提炼（Agent Host，记忆服务自己不调模型）；交互规则（助理规则引擎）；项目说明（`modules/projects`）；设置页面（工作台，`apps/workbench/src/settings-memory.ts`）。

**当前来源与 Goal：** `horizontal/memory`（`MemoryService`），旁表适配 `packages/storage`，Host 装配 `apps/local-host/src/memory/`（`memory-host.ts`、`memory-learning.ts`、`memory-upkeep.ts`；后两个经 Host 的推理端口 `hostTextGeneration` 调模型提炼与整理，写入仍由写入门决定）。需求与语义见 `specs/archive/memory-system/spec.md`；逐步的调用链见 [CALL-CHAINS §8](../system/CALL-CHAINS.md)。

**已知的边界说明：** 旁表的建库代码放在基础包 `packages/storage`，写入门与编排放在 `horizontal/memory`；保持现有包位，跨模块边界由 `pnpm boundary:check`、包 README 与评审共同守住。
