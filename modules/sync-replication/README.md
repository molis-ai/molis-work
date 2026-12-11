# 空间同步协调

空间级策略、增量传输、重试和状态。插件通过公共条目适配器提供格式与落库；不认识 Pages 的表结构。

When automatic sync is enabled, the first local change starts a 250 ms coalescing window. Later edits do not extend it. An active round or a server retry delay still takes precedence. The 1.5 s smoke check measures when the local Worker receives the push, including discovery and serialization.


## 开发要求

本人用当前策略版本取消勾选集合时，先中断正在处理旧策略的传输，再串行保存新策略。迟到的回执不得结算待上传项或推进游标。仅增加选择或提交过期版本不提前中断当前传输。

项目分区通过可信 `projectPartition` 映射复用对应 owner 的未结算计数，只观察该分区、不推进队列或加载其他项目；未提供映射或分区已停用时拒绝 `hasProjectChanges`，不能以空列表冒充已同步。Home 内容中的项目关系仍由业务 owner 解释。

`SyncRegistration.dependencies` 由可信组合根从同一声明派生完整身份。保存策略前校验所选依赖闭包，缺失、循环或未接入时拒绝，不自动扩张用户选择；共享策略不完整时只阻止对应消费者，原队列和其他健康集合保留。依赖不能由同名的另一发布者或格式替代。

可信组合根可给 `PersonalSync` 提供 `discover`，每轮与保存策略前原子刷新动态集合；构造函数不发现、不传输。固定 owner 优先，动态重复身份拒绝整份新投影并保留上次目录。`available` 只投影当前生命周期，失效集合不冒充空同步成功；原策略保留。若本机目录能确认所选发布者、签名、插件、集合和格式完全匹配，且所有分区均未启用该插件，状态仅显示等待启用。此时不创建副本、不推进游标、不标记全部完成；其他集合照常同步。同一集合已有其他项目启用时，尚未启用或已回收项目的事件先写入现有待重放队列，再推进共享流游标；不下载附件，不向插件交付。重新启用或恢复后按当前权限重放。未知身份、格式不符和已启用但无法访问的集合仍显示不可用。发现新格式不自动勾选或改写策略。Web 的实际 Host 在自己的空间内接入此端口，Host 拥有作用域映射，协调器仍不解释插件业务内容。

一轮开始时核对所选集合的完整精确身份。缺失、已停用或格式变更的选择使整轮标为未完成，保留上次成功时间；不打开失效 owner，也不阻止其余健康集合继续传输。恢复原实例或明确复核格式后，后续成功轮次才更新成功时间。

每轮先经原鉴权读取 `/v1/round` 的现行格式 1：空间策略和每个精确所选 namespace 的普通变更 head。摘要必须完整、无重复和其他集合，错误格式在写策略缓存之前拒绝；不回退旧接口。head 只用于跳过首个无变化的正文请求，不确认上传、不前移任何游标。小于已消费游标的 head 按服务恢复回退拒绝，保留本机原件和队列。本机已有容量观测且已选集合没有待上传时，自动轮次使用 `?quota=0`，空闲时只发一次请求。手动轮次、首次读取、待上传轮次使用实时额度。如果 Billing 暂时不可用而本机没有待上传，仅读取策略和变更；下一次有待上传时重新获取额度。单条和同集合批量上传使用相同的后续读取回执。并发写入或没有可采用的容量回执时，写后单独读取容量。 设置页展开容量明细时并行读取分类和实时总量。Billing 暂时不可用时仍返回分类，本次查看不写入同步轮次的额度观测。

每个集合每轮最多读 40 页、处理 40 次上传。处理上限和附件请求预算只结束当前批次，同一次手动或自动同步会在短暂等待后沿已提交游标和冻结操作继续。同步期间保留累计附件进度；两次批次连续没有新分块、游标推进或确认回执时结束该次续传并提示重试。退避、停用和撤权仍适用。分批未排干时不更新成功时间。

Team owners may opt in to reconciliation when the Worker returns `403 TEAM_POLICY_DENIED` for a frozen upload. Retry an atomic rejected batch one operation at a time. If a download already held the same key as a conflict, send its frozen operation only to the policy check. A permit or an unverifiable result keeps both sides for review. For a refused operation, verify the current head with a scoped point read before applying it under the owner's usual lifecycle reservation. Settle only the matching frozen prefix. If a later edit superseded that prefix, keep it queued, and leave the shared download cursor in place.

`status().progress` 只统计空间策略已选的集合：待上传、非等待冲突、等待关联资产、失败项及逐身份不可用数。未勾选的本机队列不混入。`complete` 只在存在选择、已有成功检查、当前未运行且无错误/剩余项时为真；新设备、未配置、达到轮次上限、离线或仍有冲突都不能据连接时间冒充完成。它是只读观察，不是回执，不保证最后检查之后远端没有新写入。

`prepare(event, {retry})` 收到与随后接收完全相同的重试语义，普通流、临时延迟重放和显式失败重试均传递此选项。准备不得删除或恢复业务内容；Projects 先复用 Storage 的只读接收判定，忽略事件、本人回执或已有本机冲突不创建缺失项目。准备后的接收仍重新检查日志；此步骤尚不等于完整异步项目生命周期接纳。

集合生命周期检查也贯穿实际传输：令牌等待后、请求派出前、响应和附件字节返回后均复查 `available`；停止的插件不能借已经冻结的上传继续提交或清队列。附件请求预算仍按整轮共用，不因为集合增加而重置。手动重试与回收操作复用同一检查。

`refreshCatalog()` 只刷新本机已启用 owner 的目录，不获取令牌、不请求云端策略或传输正文。设置和新设备提示的状态读取会先调用它，所以第一次进入即可选择独立插件，不必先执行一轮同步。构造函数仍不发现、不传输；原来无消费者的 `loadPolicy` 方法已移除，不保留并行入口。

过程项使用现行项目库与普通同步集合流程。空闲轮次查询汇总，按集合游标拉取变更。

- 负责：个人空间同步配置缓存、协议协调、进度、冲突入口。
- `resolveSyncEndpoint` 只接受可信 Host 的规范 HTTPS 来源或显式固定本机联调，默认不连接；请求禁止跟随重定向。上传路径使用服务端按 Billing 个人 WORK 权益实时核定的容量。上限和已用量均为非负安全整数，允许零额度及降级后的超额状态。满额仍下载并选择独立删除，正向队列不丢弃；最终并发准入归 D1。
- 本机选择保存在该账号 Home 的 `sync/device.json`（格式版本 1，绑定 spaceId），不进入云端空间策略；新设备未选择时无后台传输。关闭自动同步不删除队列或业务内容。
- `run()` 执行一次同步，可包含多个续传批次；`start()` 只在已明确开启时建立定期循环并立即尝试。保存集合仅在自动开启时衔接业务同步；`setDevice(false)` 中止并等待在途轮次退出，之后仍可手动执行。
- 不负责：身份签发、插件正文解释、跨 owner SQL、团队授权。
- 冲突选择先保留云端未采用分支：选本机时固定已有远端事件，选远端时按原 owner codec 归档所读本机内容；归档不进入业务下载流、不确认原上传队列。随后把原比较的 revision/state 交回 owner 同事务校验，不能以重新读取的新 state 替旧确认授权。容量不足、附件失败、格式未接入或停止期间的迟到回执均保留原件与冲突；已经成功的备份本身不表示选择已提交。
- 手动选远端时，同一次确认按每轮 32 个附件请求接续归档，并在比较窗口显示已上传进度。断网或退出后再次确认同一冲突，从本机和云端已确认的附件与分块继续。普通同步轮次仍用共用的每轮请求预算。
- `history` 是同一协调器的云端历史端口：按集合分页查找保留资产、按键分页版本、只读查看、按所查看的 source/head 恢复和明确确认的版本清理。只读查看复用原 content codec、附件清单/摘要及本机保护，不调用 prepare、接收或业务 SQL；JSON 错误不携带原文。历史与回收站优先使用已授权的本机标题。需要回退时按版本编号读取历史事件，复核分区、当前 head 和访问权限。列表只取内联标题，不下载原件；仅能从附件解码的标题保留对象编号，打开详情才完整解码。恢复在云端生成新 CAS 事件，再运行原同步/owner 校验，本机新编辑仍按原机制保留为冲突。固定原控制器 signal、账号、生命周期及策略跨越所有等待；正常目录重新发现不凭 JavaScript 对象地址认定实例失效。设置页独立显示云端与本机保留版本，两者不静默回退；语义化对比和定位仍未完成。
- 控制库保存逐项隔离、临时接收延迟及共同流游标。每轮先自动重试至多 20 条临时失败，再继续读取其他资产；超过 512 KiB 的已编码单项值独立留在待处理清单，设置显示该项的本机 UTF-8 字节数和服务端限制。本机原件和同批其余资产仍保留。只有确定未提交的超限操作，显式重试才会按精确操作标识移除冻结快照并重新取最新编辑。可能已提交的操作保持原快照。永久格式/归属失败只接受显式重试，显示在待处理清单中，同步通道成功时照常重置连接退避。两者重访旧事件均不得覆盖该键更高版本，关闭自动同步仍不启动计时器。未通过的项保留本机源、队列和错误定位，健康资产继续。冲突对比/保留版本由 owner 的公开 replica 端口读取，恢复按当前修订及本机未提交检查执行。
- `SyncRegistration.content` 由 owner 提供纯内容投影，声明字节摘要与长度，平台统一分块收发。当前接入 Artifact 原文件、Goal 聚合、Pages/Issue 内嵌图片、Images 保存终态图片、Cognia 固定历史及原件；其余已登记 DTO 使用 SDK JSON 内容切片，未接入的 owner 不因此获得附件支持。每轮最多 32 个附件请求，服务端回执及本机分块缓存可续传；完整校验、租约重查与 owner 接收完成后清除暂存。`sync/sync.db` 的 v1 → v2 升级保留原失败记录，并为它们初始化重试次数与时间。
- For a filesystem-backed owner, `SyncBlobSource.readPart` fills caller-owned chunk buffers without sharing paths. The coordinator checks the ordered whole-object SHA-256 before reserving upload and matches each sent part to that checked source. `SyncBlobReader.stage` verifies declared bytes from the same private cache before owner preparation, then supplies a verified chunk iterator during apply. History inspection never runs the owner installer. The owner owns atomic file placement; protected transport parts still use the sealed cache.
- 可信 `SyncRegistration.protection` 保护该集合的本机下载分块与延迟事件；模式在新库固定，端口被移除或改变即拒绝。分块按 namespace 隔离，完整摘要验证和 owner 接收后只释放该集合缓存；密文绑定集合、digest、长度、分块位置和校验和。私密失败原因只留固定诊断，密钥不可用不前移失败游标。`hasProtectedSyncPayloads` 是供可信密钥 owner 使用的只读技术检查，不创建缺失库；并不表示 Work owner 已接线。
- 成功上传和幂等重放均带已提交 revision；`replica.acknowledge` 只确认匹配的冻结操作前缀，不前移共同下载游标，不清掉之后的新编辑。永久校验失败持久隔离；临时不可用的键只在本轮跳过，下轮再试，不能让同集合健康资产饥饿。
- 公开入口：`@molis-ai/molis-work-module-sync-replication`。
- 测试入口：`@molis-ai/molis-work-module-sync-replication/testing`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`。
- 不变量：
  - 每次网络等待后、落地前复核账号租约；只由可信 Host 注入空间和 endpoint。
  - 只同步策略里精确身份/集合/版本，不因发现新插件自动勾选。
  - 只按顺序拉取回执推进游标；上传成功不跳过别人的并发事件。
- 改动后必跑：`node scripts/run-tests.mjs tests/personal-sync.test.ts tests/plugin-sync-foundation.test.ts`。
- 相关手册：[同步规范](../../skills/molis-plugin-dev/sync.md)。

生命周期 owner 可以在 `SyncRegistration.withMutation(scope, commit)` 中持有异步预留，最终在预留内调用一次同步 `commit`；普通接收、自动/显式重试、冲突选择和本机历史恢复都走同一边界。协调器在等待后、真正调用 adapter 前和返回后复核授权；最终 CAS 仍由 adapter 事务决定。`prepare` 仍不能删除或回收业务事实。未调用或重复调用 commit 均拒绝，不能把未执行的生命周期操作当成功。

项目分区检查可由可信装配声明 `projectPartitions`（含已停用/回收原件）及 `projectAbsent`（已刷新权威目录明确没有原件）；被动计数不加入普通上传分区，也不允许普通接收。仅在权威目录明确缺席时返回无分区内容，不能把停止或失联实例当作不存在。

同步注册可提供 `locate(key)`，仅由可信 owner 绑定产生本机导航；冲突与恢复检查一并返回位置。比较界面显示变化字段并保留完整版本导出，原内容定位只接受同源地址；不通过导航授予编辑或执行权限。

可信注册的可选 `prepareUploads` 仅在用户已选择集合、下载处理后、冻结上传值前执行；返回的失败 key 保留队列并独立跳过，本轮其他 key 与下载继续。`refresh` 仅刷新被动目录，不初始化 Agent Runtime 或导出正文。Coding 原 SDK 派生历史使用此端口；终态变更保留未结算日志，不能在完整历史未导出时删除项目。

已选集合在正常轮次完成上传处理后可通过 `SyncReplicaAdapter.maintain()` 执行 owner 的有界文件清理；未选择的集合不调用。共同层不扫描目录或启动任务，owner 保留当前与恢复引用，Runtime 与分区包装仍执行原账号/安装/激活检查。此端口不代表全局运维演练。
