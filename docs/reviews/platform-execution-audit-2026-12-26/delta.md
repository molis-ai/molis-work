# Work 增量复核

[阶段一总表](report.md)　·　以下记录对应报告中的固定版本（原始离线包取回与校验见总表）。

[返回总表](report.md)　逐提交逐文件（`changes.tsv`，原始明细表已移出工作树）　[五个检出与树](versions.tsv)　证据行对照（包内 `evidence-delta.tsv`）　[测试逐文件](tests.tsv)

本轮从前版 W 起按 Git 祖先顺序切了三个区间。用户指定的四个提交到 B 为止。V 是本轮开工时抓取的主分析版，T 是复核期间新增七个提交之后的固定增量版。后两个区间单列，不把后来出现的行为归到前四个提交。下文位置均相对所属区间终点。逐文件表 287 行包含同一文件在不同提交的重复变化。

## W → B　指定四个提交

**31 个文件，增加 366 行、删除 123 行。** 这些是主干已有的差异，审计没有改源文件。没有改 SDK 子树或运行时任务主链。

|提交|实际入口和交错|横向判断|
|---|---|---|
|`611148ef50ef` #4104|`apps/workbench/src/assistant-text-html.ts:80,93–97 assistantInlineHtml` 解析助手回复中引号内的强调，保留原有打开对象约束。|回复的显示规则。与发送、记录用户输入、模型工具选择无关。|
|`69905cb25fa9` #4105|`plugins/native/coding/src/browser/rich-text.ts:61–63 turnHtml` 对本人输入按原文转义，模型回复另作富文本解释。|用户原话和生成内容的语义不同。保留两种处理，不能为消除相似代码把本人输入也当 Markdown。|
|`cde15f9b4e56` #4060|`apps/workbench/src/browser/contextual/carry-source.ts:139,185,293 carriesWords / reportCarry` 在临时禁选之前取词。同目录 `entry.ts:61,72,105,181,198 listenToCarry` 与 `plugin-frame/navigation.ts:466,468` 恢复框架焦点时重报选区。`contextual/bus.ts:430` 清理旧回复，`contextual/view.ts` 监听当前选区。|选中文本、焦点移出、回来拖、放弃拖动或切换目标分别核对。旧框架状态上报与当前拖动载荷分层。首轮有一次未起拖，保留失败记录。|
|`8159fc9e44cb` #4070|`packages/plugin-sdk/src/browser.ts:208 afterPress`、`:244 pressOver` 共用按下期间的刷新延迟。消费者为 `plugins/native/issues/src/browser/list.ts:49,73,113,156`、`risk/src/browser/client.ts:66`、`workflows/src/browser/page.ts:115`（后两处均相对 plugins/native）。|按下遇异步刷新时保留待绘内容，点击、抬手、取消、失焦及销毁负责释放或清理，触摸另有 350 ms 窗口。各列表仍决定目标行、排除控件与还原视图。现有共享机制足够，未发现需要另并的三套刷新器。|

B 首跑 13 文件，含 8 个浏览器文件，173/174。`tests/context-carry.e2e.test.ts:130` 的返回拖动用例，选词“开放”仍在，拖动探针报 `The drag says: nothing, there is no drag`。同 SHA 重新单跑 1/1，整文件 6/6。V 该子项 1/1，T 整文件 6/6。仅能确定首跑未起拖，原因未定。没有改等待或重试上限使它变绿。

## B → V　继续开工时多出的四个提交

**154 个文件，增加 2,668 行、删除 1,536 行。** 对 111 项影响最大的是 #4103。旧的 Coding 自行推进路径已经撤下，继续沿用旧位置会误报。

1. **`6fea41683ada` #4103**　`apps/local-host/src/partition-plugin-host.ts:307–325 continueRound` 先看有效租约和许可，委派先问 `dispatches.goOn`。`apps/local-host/src/plugin-platform.ts:447–453` 仅排队且有贡献时走 `onContinue`，其余经 `executor.goOn`、`agent-host-composition.ts:380`、`horizontal/agent-host/src/rounds/going-on.ts:16,22,24,31,41,82`。忙碌稍后再试，手动续做与启动时消费下轮角色分开。接收方为 `apps/local-host/src/agent-works.ts:283–299`。Coding 的 `plugins/native/coding/src/plugin.ts:70 onContinue` 通过 `routes.ts:88` 交给 `waits.ts:86,121,149–153 startByItself / goOn`。旧 `waits.ts:152 agent.collaboration.read` 已移除，C40 的 9 个旧点对上 8 个，余下 1 个明确销项。停放的补答从 `routes-sessions.ts:524` 交 `start-round.ts:414,420` 接回并检查恢复。不能再按旧 reopen 分支计一次启动。

   **X01 仍成立于装配差异。** `horizontal/agent-host/src/adapters/prologue-collaboration.ts:80–94,106,118,123–125,244–249` 安排 Work 回问，去掉 `again`，有些拒绝转换为稍后。上游 `packages/sdk/src/orchestration/core/continuations.ts:517 startWithHost` 支持 `later.again`。实跑接回和排队只有预期轮次，未见两个时钟同时命中。选择唯一推进者前要保留安装过滤、本人持有、永久拒绝与忙碌的区别。
2. **`973dc11b5039` #4124**　14 个文档路径，仅核差异清单，未牵涉生产入口。
3. **`600880169e9d` #4107**　`apps/workbench/src/browser/agent-review/entry.ts:47 agentReviews`、`decisions.ts:24 agentReviewDeckDecisions`、`requests.ts:21,32 reviewRequests.lookup`、`redraw.ts:13 redrawList`。检查点击后刷新、版本变化、回复丢失后回读。共享卡仍由 Host 决定，TS 改造没有引入另一套决定状态。
4. **`94753ec7ddc6` #4118**　只改 `tests/closed-permissions.e2e.test.ts`。展示稳定后点一次，失败与明确重试分开断言。未改运行时权限合同。

## V → T　收尾时新增的七个提交

**95 个文件，增加 1,521 行、删除 267 行。** 包含 24 个改动的测试文件，分别跑了 20 个非浏览器文件和 4 个独立浏览器文件，另重跑 3 个审计驱动。共 449/449。

|提交|重新核实的边界|对结论的影响|
|---|---|---|
|`38bd2f417cd3` #4121|`modules/sync-replication/src/sync-cycle.ts:97–99,115–122 syncItemFailures` 按到期条件选 20 个，重排给新 rowid，标识仍用 key 和 revision，拒绝旧修订覆盖。|解决等待依赖的队首反复占位。W04 是冲突视图分页快照，两个职责保留。|
|`4be15d91eb1c` #4116|`packages/contracts/src/services/memory.ts:701 memoryActions` 及建、改、导入调用方保留完整名称和说明。|同一内容规则。未新增召回、授权或第二写入者。|
|`095ddea79ad1` #4117|`apps/workbench/src/browser/memory/store.ts:15,37–38,73–80,93–99 store / forget / takeBack`。忘记时更新本地观察版本，忽略旧列表，撤销只恢复一次。|处理过时读取和重复撤回。持久事实仍由记忆服务持有。|
|`e98b2414dd77` #4110|`horizontal/agent-host/src/adapters/prologue-unknown-writes.ts:85 confirmedSteps` 将回答与板上结论按 call_id 合并，冲突不选一边。`prologue-recovery.ts:110–116,216,236,439–446 readSettlements` 复用到恢复和保存历史，工作台与 Coding 共用 `packages/plugin-sdk/src/ui/reading-turn.ts:15,68`。|展示与已核实结果已有稳定键。W06 另查 `apps/local-host/src/assistant/assistant-dispatch.ts:428 settleUnsent` 和 `assistant-work-reads.ts:773` 的未发出推定，仍存在。不能把结果展示的收敛算为发送判据收敛。|
|`3d42b24a06bc` #4109|`plugins/native/goals/src/browser/page-refresh.ts:70,80,232–234 keepUnsent` 保存并恢复列表和详情的未交表单。|目标业务局部状态，未另起通用持久化。|
|`bbd7a4e9d810` #4091|`plugins/official-integrations/catalog/src/services/clickup/spec.ts:8–15 stretch` 按返回大小拆时间窗。`plugins/native/feed/src/source-service.ts:71–77,106 historyDeleted` 按是否删历史决定新建或复用。删除无人读取的 `managedRuntimeResponseSnapshot`、快照类型及 observer 参数。|前两项是来源约束。快照胶水已经消失，从建议中扣除。X03 的尝试循环仍在，详见下表。|
|`b58bf87f05bb` #4095|`modules/local-collab/src/im/index.ts:126,191,557,567–577 createImDomain`、`apps/local-host/src/discussion-actions.ts:28–37 discussionProvider` 及 `apps/workbench/src/browser/contextual/carry-source.ts:326–358 reportCarry`。讨论结论携带来源，框内外选区与拖动继续落共享服务。|核对本地讨论、通知、来源定位与选区。实际异机团队交接未运行。没有将本地结果外推为在线协作通过。|

### 定位回查

逐行记录（包内 `evidence-delta.tsv`）共 3,430 个引用，含不同能力对同一位置的复用。2,927 个引用所在文件没有变化，375 个属于固定的上游，123 个源码行保持原文且文件有变化，5 个引用的原句变化，均属 #4091 的同一文件。相同行只用于定位，变更行为按上文核查。

|V 行|T 行|`horizontal/agent-host/src/adapters/prologue-managed-metadata.ts`|
|---|---|---|
|217|199|`executeManagedAttempts` 直接收 retry。X03 与 25、49 两组共用此处。|
|279|257|`withManagedResponseMetadataHost` 选项只保留 retry。|
|303|277、279、281|`executeModelNetwork` 无 state 直交宿主，state.retry 仍进托管尝试。|

V 的 111 项用于完整定位，T 只做对应变化与交错回归。没有在 T 重跑 V 全部 178 个文件。
