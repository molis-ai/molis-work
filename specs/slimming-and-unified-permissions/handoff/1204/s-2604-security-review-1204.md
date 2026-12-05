# PR #2604 安全与正确性一次性评审（S 线，12-04）

评审对象：`refs/tmp/pr2604-c`（f726db4596，含 origin/main 82bd1a38b7）。只读：没有构建、没有跑测试、没有改文件、没有发评论。行号都按 PR 头。
标记：【已核实】读过代码或测试；【推断】从代码推出来、没跑过；【未证实】没查到底。

**总结论：有要问用户的**（有一处 PR 正文没列出的「由拒变放」，见下面第一节；另有三处必须改，改完再入队）

---

## 〇、PR 正文没列出的「由拒变放」（交统筹决定要不要问用户）

### Z1. 插件在输入里冒填别的主人：从「拒绝并回滚」变成「不理这个字段、照常写成自己的」【已核实】

- main 上 `S-68 ATTN-OWNER-02` 断言冒填外主人的 `create` 被拒（`actions.forbidden`，事务什么都不写）；`ATTN-OWNER-03` 断言冒填外主人的 `deleteSubject` 被拒（`actions.forbidden`）。
- PR 头上两条用例都改成「调用成功」：
  - `tests/security-invariants-plugin-project-services.test.ts:280-295`：同样的冒填 `create` 现在 `created === true`，条目记成写入者自己的（L287-288），只断言被冒名的主人条目没变。
  - 同文件 `:299-307`：冒填的 `deleteSubject` 不再被拒，删的是写入者自己的同名对象（没有，所以 `gate.value === 0`，L304）。
  - `tests/feed-runtime-ports.test.ts`（RAC-506）删掉了 `create({ owner_plugin_id: GOALS })` 被拒、按 GOALS 的 `findForSubject`/`deleteSubject` 被拒三条断言，换成「别的项目」被拒。
- 原因：合同里 `PluginAttentionEntryInput` 不再有主人字段（`packages/contracts/src/platform/plugin-attention.ts:147-154`，main 上它继承了带 `owner_plugin_id` 的 `PluginAttentionSubjectReference`），主人一律从安装位置来，多给的字段被忽略。
- 影响判断：冒名本身仍然没有任何效果（外主人的条目、事件、流水账都不变，测试有断言），符合「可信身份从调用上下文来」。但对调用方来说，原来会报错的调用现在静默成功、写进了自己名下。
- PR 正文「拒绝 → 放行的变化」只列了「两个主人持有同一 entry_id」一条；「带 S- 编号的用例变化」里也没列 ATTN-OWNER-02/03 的断言从 `rejects` 改成成功（只提了两条改名到 S-attention-handling）。按「S- 用例变红要先报」的口径，至少要在正文单列。
- 两种处理（交统筹 / 用户定）：
  - (甲) 接受现状，只在 PR 正文「拒绝 → 放行」与「带 S- 编号的用例变化」两节补列；
  - (乙) 更严：SDK `attentionEntries().create`/`deleteSubject` 与共享库 `join` 遇到输入里带 `owner_plugin_*` 等未知字段直接 `actions.input_invalid`，ATTN-OWNER-02/03 恢复「拒绝」断言。

### Z2. 只停下（stopped）的主人的条目现在进「等你处理」【已核实，PR 已在「请留意」列出】

- `apps/local-host/src/attention-reader.ts:43` 隐藏状态只有 disabled/quarantined/uninstalled，stopped/crashed 照读（测试 `RAC-807 (e)`）。PR 正文 L46「请留意」写了，但没放进「拒绝 → 放行的变化」一节。建议挪进去，免得统筹漏看。

---

## 一、必须改

### M1. 概览通知的 `row_id` 手拼，没走唯一构造函数【已核实】

- `apps/local-host/src/attention-reader.ts:247`：`row_id: \`${entry.owner_plugin_uuid}:${entry.entry_id}\``。
- 统筹定的条件 1 是「只有一个构造/拆分函数」，合同注释也写着「Build it only here」（`packages/contracts/src/platform/plugin-attention.ts:98-101`）。仓里其余地方（Inbox、Feed、Home）都用 `attentionEntryKey`（grep 核过），只剩这一处手拼。改成 `attentionEntryKey(entry)` 即可，行为不变。

### M2. C 线提的跨设备「删后同 ID 重建」同步小问题没记到 113 页【已核实】

- C 线笔记 `c-2604-contract-review-1204.md:37`：一边删后同 ID 重建（新 incarnation、修订 1），另一边仍是旧条目修订 1，同步只按修订与内容取舍、不把不同 incarnation 当不同条目，哪边都可能留下。C 的结论是「记 113 页即可」。
- `specs/post-anticorruption-roadmap/reference/batches/113.md` L223-237 这一节没有这条（grep `incarnation`/`创建号` 只有 L233 的创建号本身）。
- 实际代码：`apps/local-host/src/attention-sync.ts:71-74` 收到的值与本机行逐列比较（含 `incarnation`），不同就按 `max(收到的修订, 本机修订+1)` 覆盖。也就是说 incarnation 会跟着内容一起换，本机处置因 `seen_incarnation` 不等而失效（这一面没问题）；但「两条哪条留下」确实只看修订，C 的描述成立【推断】。
- 要做：在 113 页第 20 项下补一行，挂到 X-2a 或 Inbox 搬家刀。

### M3. PR 正文的 S- 用例变化清单不全【已核实】

- 除 Z1 的 ATTN-OWNER-02/03 外，`ATTN-OWNER-04`（`tests/security-invariants-plugin-project-services.test.ts:310-344`）语义也变了：main 上标题是「另一写入者可以按全局 ID 关条目」，现在共享库 `join` 路径拒绝（`attention.entry_not_found`，L316，收紧），同时新增断言「另一插件经 `services.attention.setStatus` 可以给别的主人的条目记人的处置」（L321-330）。这一条也没在「带 S- 编号的用例变化」里列。
- `ATTN-OWNER-06`、`ATTN-OWNER-08` 两条标题也改了（拒绝断言保留，只是对象从「未归属条目」换成「自己的条目」）。
- 要做：正文补列这几条改了什么、哪条收紧、哪条放开（放开的见 Z1）。

---

## 二、建议

### S1. `services.attention.setStatus` 的合同注释写「after beforeEffect」，代码并不等 beforeEffect【推断】

- 合同 `packages/contracts/src/platform/plugin-attention.ts:180-184` 与服务注释 `apps/local-host/src/plugin-attention-service.ts:86-87` 都写「需要可写的并行调用（beforeEffect 之后）」。
- 实际 `gateFor().write`（同文件 L60-75）对动作调用只查：在调用内、同项目、非只读、`scheduling: "concurrent"`、动作声明了权限，加同步的 `assertCapturedPluginActionCurrent`；只有场景回调要求 `beforeEffect` 已返回（L71）。证据服务的写路是先 `await scope.caller.beforeEffect()`（`plugin-evidence-service.ts:55-63`）。
- 和 main 比：main 的 `join` 也是同一个 `gate.write` 加事务内的同步检查，没有看到另外强制 beforeEffect（`apps/local-host/src/plugin-transaction.ts` 的 `joinPluginTransaction` 只调 `transaction.check()`）。平台口径也是「写之前同步问一次就算最终检查」（`packages/plugin-runtime/src/action-scope.ts` `assertPluginActionCurrent` 注释）。所以我判断**不算放宽**，但注释夸大了。
- 建议二选一：注释改成「写前同步核对当前调用」；或者像证据服务那样在服务里 `await scope.caller.beforeEffect()` 再同步核一次（更严）。

### S2. 任何有 `attention:write` 的插件都能给任何主人的条目记「人的处置」【已核实，和 main 等价】

- `plugin-attention-service.ts:106-121`：条目引用（含主人）来自调用方输入，`by` 记调用者的 `audit_actor_id ?? actor_id`。夹具 `tests/fixtures/attention-owner-plugin.ts:38-41/77-80` 和 ATTN-OWNER-04 L321-330 都在用这一点。
- main 上的说明本来就是「按全局 ID 关/开条目仍归任何 attention:write 持有者」，所以不是新放开。
- 但新语义叫「人的处置」，记录里分不出是本人点的、AI 代办的还是插件后台自己记的（只有 actor 字符串）。建议：(a) S-attention-handling 文档写明「谁都能记，记的是调用者」；(b) 以后要不要只认本人入口，交统筹看是否要问用户（不是本 PR 的放宽，不挡）。

### S3. Inbox 传给平台的「看到的修订」是 beforeEffect 之后现读的修订【已核实】

- `plugins/native/inbox/src/plugin.ts:196-211`：`await caller.beforeEffect()` 之后重新 `entryOf`，把那时的 `current.revision` 当 `seenRevision` 传（L207-209）。效果是「最后一次操作为准」，和 main 等价；但如果主人在本人看页面之后、点按钮之前改了内容，人的处置会盖到新修订上。
- 建议路由与动作输入带上页面看到的修订（可选字段），没有时再退到现读。不挡本 PR。

### S4. `desktop-tui` 幂等断言变弱【已核实】

- `tests/desktop-tui.test.ts:1761-1781`：done、再 done、再 open 三次都断言 `revision === 1`。人的处置不抬高主人修订是预期的（不是遮住回归），但「重复同一结果是幂等的」这句现在恒真。建议改断言处置记录（`handling.at`/`by` 第二次不变，或处置行数不变）。`home-mcp-actions.test.ts:167-170` 同理，属预期变化。

### S5. 平台同步集合显示名

- `ATTENTION_SYNC_COLLECTION.title` 仍是英文原文 "Attention"（`plugin-attention.ts:54-57`），PR 已列入 ② 窗口一并看，同意。

---

## 三、已核实无问题

1. **键的四个条件**
   - 唯一构造/拆分：`attentionEntryKey`/`attentionEntryOfKey`（`plugin-attention.ts:100-113`）；只在第一个 `:` 处分开，主人部分必须是插件 UUID、条目部分非空，否则 `undefined`。除 M1 一处外没有手拼。
   - 键只用于寻址：Inbox `entryOf`（`plugins/native/inbox/src/plugin.ts:116-120`）拆键后经 `attention.getWaiting` 向那个主人读；主人身份仍由平台从安装位置判定，伪造、裸 ID、未安装主人、`not-a-plugin:`、`${a.id}:`、`:same-id` 一律 `inbox.entry_not_found`，空键 `actions.input_invalid`，没有 `inbox:write` 的调用方 `actions.forbidden`（`tests/security-invariants-attention-inbox.test.ts:625` 起，伪造清单 L655）。
   - 两个主人同 ID 并存、`:` 出现在 ID 里属于 ID：同一用例覆盖。
   - 键不给人看：只进 `data-inbox-entry-key` 属性、工作流 `item_id`、判断对象 id、给模型的 `entry_key`（Feed `information-plan.ts:82`）；界面文字用标题。
   - SI 记录 `docs/system/security-invariants/S-inbox-entry-key.md` 引用的测试名在 PR 头都存在（含 `pages-cross-module` W5-01-PAGES-08、`inbox-action-scenes` QEA-147）。
2. **谁能建、改、删条目**：自有库主人只经 SDK `attentionEntries(tx, declaration)` 写自己的分区库（`packages/plugin-sdk/src/attention-entries.ts:139-189`），条目不存主人与项目号；平台只读（`attention-reader.ts:92-107`，只读连接、拒符号链接、路径经 `assertOwnPartitionFile`）。没声明/没授权/没可信归档 Manifest 的主人零参与（`attentionOwnersOf` L50-62，`trustedManifestOf` L65-72）。共享库 `join.setStatus` 加了 `own(entryId)` 检查，比 main 严。
3. **处置**：只写平台 `attention_dispositions`，不碰主人行；`seen = min(seenRevision, current.revision)` 防伪造未来修订；记 `seen_incarnation`，`effectiveAttention` 不等就当没有处置（`modules/attention-resumption/src/index.ts:345-357`）；删后同 ID 重建不继承（`security-invariants-attention-inbox.test.ts:551`）。
4. **卸载与删除项目**：删数据卸载才清处置（`plugin-installation-cleanup.ts:84` 只在 `dataGoes` 时调 `forgetRetainedInstallationRecords`；项目级 L97-100 清本分区，Home 级 L101-103 逐个磁盘分区清）；保留数据卸载不清（测试 L564）；Home 级清理只动这个主人（测试 L583）；重装并丢弃旧数据也走同一清理（`installed-plugin-lifecycle.ts:274-277`），且即使漏清，新创建号也让旧处置失效。删项目：`attention_dispositions` 在分区主库、列入 ROOTED（`tests/project-database-baseline.test.ts:40`），随分区删除【推断：未逐行读删除服务】。
5. **读侧过滤**：跨项目由 `gate.read` 拒（`plugin-attention-service.ts:56`）；停用/隔离/卸载主人不读；不合声明的行丢弃并记不含内容的诊断，已登记 `OBSERVATION_COVERAGE_PLAN`（`horizontal/observation/src/coverage-plan.ts` 新增 `home.attention_entry_dropped`、`home.attention_owner_unreadable`），三语词条 `host_diagnostic_only` 齐。
6. **同步**：绑定由平台给（`attention-sync.ts:20-35`，`partition-plugin-host.ts` `syncOwner` 与 `plugin-executor.ts` 启动时合并），主人不写同步代码；集合挂在主人自己的库上，对端无法写别的主人的表；键必须是本分区（L45）、空间必须一致（L83）、条目按声明重核（L85）；修订不回退。测试 `security-invariants-attention-sync.test.ts` 新用例覆盖未声明种类、别的空间、别的分区、修订 0 被拒且不改数据。沙箱代码包不同步已记 X-2a。
7. **legacy → shared-library 改名**：服务里只有 `sharedLibraryJoin` 一处新名，旧 `legacyDecisionEntry` 是测试里删掉的辅助函数；共享库路径行为除 `own()` 收紧外与 main 一致。
8. **带编号夹具**：`UPP-06` 夹具改为两项目装 Goals、写 Goals 声明的 `goal_decision`，原断言（本人读两项、完成的不列、助理未授权读不到、授权只见 A 的标题、撤回即生效）全部保留，只把 `row_id` 换成键（`security-invariants-partition-isolation.test.ts:1330-1366`）；`goal-decision-attention` 夹具补完成时间，断言意图不变；S-68 → S-attention-handling 两条改名，原断言保留。
9. **其它**：`join?` 的删除归 Goals 搬家 PR，已在合同注释与 113 页删除刀①写明；没有新增 sleep；路由与场景里的 `as` 是原有强转改字段名，不是新增；存储改动按开发前阶段 v1 原地改，`CONTRACT-CHANGES.md` 第 8 节已记。

---

## 四、未证实

- 插件项目库 `database.transaction` 在并行动作里是否强制先过 beforeEffect（决定 S1 是不是真的完全等价）：没读到 SDK 事务开启处。
- 删除项目时分区主库确实整体删除、没有残留 `attention_dispositions`：没逐行读 `project-deletion-service.ts`。
- `project_attention` 副本带处置跨设备同步时 `seen_incarnation` 是否随行（C 线说 `replication.ts:43/107` 已带，我没复核）。
- 给模型的 `entry_key`（Feed 提示词 `draft_pages`）会不会被模型原样写进给人看的文字：只核到它不在界面文案里。
