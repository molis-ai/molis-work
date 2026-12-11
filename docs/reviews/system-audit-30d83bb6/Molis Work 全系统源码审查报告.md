# Molis Work 全系统源码审查

**终审报告 · 30d83bb6d8d9f54885dd7d20f3117787511968e1**

## 一、结论与范围

该版本在几条正常的单人使用路径上会给出成功回执，随后却找不回刚保存的数据，或者把旧证据算给新要求。优先修复移动、同步、保存和验收归属。已核实例中，多个插件共用的分区装配和事务前核权值得保留。缺陷集中在跨越两个主人或两次异步操作之后，最后一次决定仍使用了过期信息。

三项实测直接影响修复顺序。问卷回执已发而两库均无新增答卷；发送端能下载完整大文件，接收端却只有“可用”登记；验收 V1 仍在读取时修改为 V2，旧依据被计入 V2。第三节给出三条链路各该在哪次提交前核对，以及能区分新旧行为的断言。

固定树共 **10,518** 个 Git 条目。应审 **10,228** 个，已通读 **10,228** 个，仅检索 **0** 个，待读 **0** 个。另有 **290** 个按用途排除。全系统文件阅读已完成。 [逐文件状态、对象 SHA 与阅读记录](逐文件阅读明细.tsv)

远端 main 在取证时经 `git ls-remote origin refs/heads/main` 核实。初始本地跟踪引用是 `a3905ed2007b430b3fc6057cfe36bb306a5de884`，主检出是 `97f1282d108ad2feb43c8375e77f40f6ede95564`。行号、源码判断和本轮定向试验均绑定本页标题中的 SHA。主检出的四组未跟踪内容在本次审查范围之外。审查使用独立工作树、合成数据及隔离 Home，产物写在仓库外。 [受检提交](https://github.com/molis-ai/molis-work/commit/30d83bb6d8d9f54885dd7d20f3117787511968e1) · [范围与完成条件](审查目标.md)

## 二、代码覆盖表

按最近的包、原生 crate 或独立目录归属，每个 Git 条目计一次。已通读、仅检索与待读三列之和为应审数。排除包括 72 份完整许可证、215 份纯历史媒体和 3 个单独核过来源、内容及消费者的外部封包。被运行时或构建加载的图片、字体、例子、模板和生成器输入均按实际用途登记。 [包清单与公开入口](包清单与公开入口.tsv) · [表的主人](表的声明归属.tsv) · [符号与类型](符号与类型.tsv) · [生成与依赖核对](外部包来源与校验.tsv)

| 范围 | 应审 | 已通读 | 仅检索 | 待读 | 排除及依据 | 关键符号或明细位置 |
|---|---:|---:|---:|---:|---|---|
| `.claude` | 1 | 1 | 0 | 0 | 0 | 明细「范围」列同名 |
| `.cursor` | 1 | 1 | 0 | 0 | 0 | 明细「范围」列同名 |
| `.github` | 8 | 8 | 0 | 0 | 0 | 明细「范围」列同名 |
| `apps/cli` | 7 | 7 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `apps/desktop` | 47 | 47 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `apps/desktop/src-tauri` | 20 | 20 | 0 | 0 | 0 | 明细「范围」列同名 |
| `apps/local-host` | 950 | 950 | 0 | 0 | 1 许可全文 | cloudImHttp、matchPageRoute |
| `apps/mcp` | 17 | 17 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `apps/server` | 6 | 6 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `apps/sync-worker` | 28 | 28 | 0 | 0 | 0 | 明细「范围」列同名 |
| `apps/workbench` | 571 | 571 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `config` | 3 | 3 | 0 | 0 | 0 | 明细「范围」列同名 |
| `docs` | 947 | 947 | 0 | 0 | 122 归档图片或录像 | 明细「范围」列同名 |
| `examples` | 4 | 4 | 0 | 0 | 0 | 明细「范围」列同名 |
| `examples/personal-sync-plugin` | 4 | 4 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `examples/personal-sync-tools` | 4 | 4 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `examples/plugin-sample` | 7 | 7 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `examples/probe-plugin` | 9 | 9 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/account` | 28 | 28 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/agent-host` | 156 | 156 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/appearance` | 10 | 10 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/blueprints` | 9 | 9 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/evaluation` | 14 | 14 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/kit` | 4 | 4 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/knowledge` | 14 | 14 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/mainline` | 7 | 7 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/memory` | 39 | 39 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/observation` | 26 | 26 | 0 | 0 | 1 许可全文 | ObservationLayer、writer、records |
| `horizontal/permissions` | 14 | 14 | 0 | 0 | 1 许可全文 | UnifiedPermissionService |
| `horizontal/placement` | 9 | 9 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/plugin-studio` | 30 | 30 | 0 | 0 | 1 许可全文 | StudioDrafts、bundle |
| `horizontal/runtime-host` | 7 | 7 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/scheduler` | 5 | 5 | 0 | 0 | 1 许可全文 | DueRegistry、DueTimer |
| `horizontal/search` | 6 | 6 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/sessions` | 29 | 29 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `horizontal/surfaces` | 19 | 19 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `modules/acceptance` | 9 | 9 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `modules/artifacts` | 33 | 33 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `modules/attention-resumption` | 5 | 5 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `modules/characters` | 20 | 20 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `modules/context-ledger` | 10 | 10 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `modules/judgment-rules` | 21 | 21 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `modules/local-collab` | 27 | 27 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `modules/private-work-context` | 14 | 14 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `modules/projects` | 27 | 27 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `modules/shelf` | 148 | 148 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `modules/sync-replication` | 29 | 29 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `packages/contracts` | 231 | 231 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `packages/design-system` | 155 | 155 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `packages/kernel` | 24 | 24 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `packages/plugin-runtime` | 68 | 68 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `packages/plugin-sdk` | 183 | 183 | 0 | 0 | 1 许可全文 | addLocalDays、page-routes |
| `packages/storage` | 66 | 66 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `packages/test-kit` | 23 | 23 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `packages/ui-host` | 18 | 18 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins` | 101 | 101 | 0 | 0 | 0 | 明细「范围」列同名 |
| `plugins/native/coding` | 293 | 293 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/cognia` | 54 | 54 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/dataset` | 46 | 46 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/diff` | 22 | 22 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/feed` | 134 | 134 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/form` | 51 | 51 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/git` | 54 | 54 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/goals` | 276 | 276 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/images` | 49 | 49 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/inbox` | 36 | 36 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/issues` | 46 | 46 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/jelly` | 38 | 38 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/lingguang` | 40 | 40 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/pages` | 144 | 144 | 0 | 0 | 1 许可全文 | enqueueSave、PagesStore |
| `plugins/native/ppt` | 51 | 51 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/risk` | 38 | 38 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/schedule` | 66 | 66 | 0 | 0 | 1 许可全文 | parseScheduledAgentReply |
| `plugins/native/todo` | 79 | 79 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/work-brief` | 35 | 35 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `plugins/native/workflows` | 60 | 60 | 0 | 0 | 1 许可全文 | applyFunctionRule |
| `plugins/official-integrations/catalog` | 244 | 244 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `scripts` | 149 | 149 | 0 | 0 | 0 | 明细「范围」列同名 |
| `secrets.example` | 3 | 3 | 0 | 0 | 0 | 明细「范围」列同名 |
| `server` | 45 | 45 | 0 | 0 | 1 许可全文 | im::send、change_store |
| `skills` | 9 | 9 | 0 | 0 | 0 | 明细「范围」列同名 |
| `specs` | 1696 | 1696 | 0 | 0 | 93 归档图片或录像 | 明细「范围」列同名 |
| `tests` | 2070 | 2070 | 0 | 0 | 0 | 明细「范围」列同名 |
| `tooling` | 36 | 36 | 0 | 0 | 0 | 明细「范围」列同名 |
| `tooling/design-board` | 50 | 50 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `tooling/plugin-cli` | 14 | 14 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| `vendor` | 10 | 10 | 0 | 0 | 3 外部发行封包 | 明细「范围」列同名 |
| `仓库根` | 18 | 18 | 0 | 0 | 1 许可全文 | 明细「范围」列同名 |
| **合计** | **10228** | **10228** | **0** | **0** | **290** | **Git 跟踪 10518 项** |

[按包查看实际决定、消费者和四项专项](各包决定与四项专项索引.md)

## 三、已确认的问题

P1 表示已确认有数据丢失、错误验收、关键工作中断或同等级影响；P2 表示普通合法输入得到错误结果或承诺能力不可用；P3 用于较小范围的错误与维护问题。以下按修复会防住的用户后果列出关键项。完整问题按模块保留版本行号、正反例及验证方法。 [逐项问题与验证](逐项问题与验证.md)

### P1　移动完成后，新答卷、快照或对话在两边都找不到

按生产移动顺序调用两端 FormStore。目标收下两份答卷后，源端又给第三份答卷发出收据。源端随后返回移除成功，源库剩零份、目标库只有两份。数据表的历史快照和灵光的对话有相同交错。三个主人都只用根记录版本许可删除，新增子记录不会更新这个版本。把源端最终移除绑定到导出过的完整集合，或留住新增加的记录；验收时必须关闭并重开源、目标两份库，再按收据 ID 查。各插件应保留已有的定义版本和可撤销路径。 [聚合导出](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/form/src/store.ts#L249) · [收答](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/form/src/store.ts#L348) · [源端删除](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/form/src/store.ts#L295) · [跨分区协调](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/placement/src/index.ts#L459) · [表单移动与回答归属](审查底稿/表单移动与回答归属.md)

[数据表的快照与移动证据](审查底稿/数据表原件与移动.md) · [灵光的对话与移动证据](审查底稿/灵光原话与交接.md)

### P1　同步显示“可用”，接收方却读不到原件

6,000,001 字节文件在发送端能完整下载。发送器只处理内联内容，接收端把不含正文的版本登记为可用；640 字节对照逐字节相等。由原件主人在接收确认前校验完整字节，用公开下载口校验最终结果。此项有两套本地存储的工程证据。 [原件表示](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/modules/artifacts/src/artifact-document-import.ts#L251) · [发送与恢复](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/modules/artifacts/src/sync-content.ts#L24) · [Host 注册](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/personal-artifact-sync.ts#L153) · [实际下载](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/artifact-library-http.ts#L293) · [成果原件与复制](审查底稿/成果原件与复制.md)

### P1　旧同步端删除自己的最后一行时，也会删掉它不认识的数据

带未知扩展的集合进入较早的读取器后，增加一行仍能把扩展传回；再只删除这行，整个集合却变成 null。修复出站删除判断，继续透传仍有内容的未知扩展，在两种读取能力之间验证新增、删除及重开。 [存储读取](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/packages/storage/src/project-replica-content.ts#L72) · [Host 第二处判断](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/plugin-sync-sections.ts#L60) · [数据往返](验证/存储清理与旧端同步复核.log.txt) · [存储清理与未知同步字段](审查底稿/存储清理与未知同步字段.md)

### P1　六个合规引用足以使整个知识库无法同步

Cognia 正常保存六份有来源的引用，出站校验器却只容许五份和固定标签。应由本地主人与同步消费者共享公开引用形状，保留每条来源和固定版本核对。验六份和五份均可回读，还要保留无效引用的拒绝断言。 [生成选材](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/cognia/src/ai.ts#L62) · [全库读取](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/cognia/src/replication.ts#L22) · [字段核验](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/cognia/src/sync-validation.ts#L26) · [引用数和标签](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/cognia/src/sync-validation.ts#L36) · [知识库引用与实际同步](审查底稿/知识库引用与实际同步.md)

### P1　两次成功的单人保存互相覆盖

Pages 一窗改标题，另一窗用原草稿只改正文。第二次保存把旧标题也传回。从同一份内存 SQLite 回读第 3 版，新正文还在，标题却退回旧值。此处调用了生产保存函数，编辑器和 HTTP 使用测试夹具。保持现有按块合并，只提交本人改过的字段。另在资料库中验证了退出未编辑窗口仍会覆盖另一窗口的正文；相同验收需要分别覆盖两个公开入口。 [浏览器请求](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/pages/src/browser/editor.ts#L138) · [存储决定](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/pages/src/store.ts#L209) · [已有块合并断言](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/tests/pages-actions.test.ts#L48) · [页面多窗保存](审查底稿/页面多窗保存.md)

### P1　验收要求改过，旧证据还能满足新版本

核查 V1 期间把要求改成 V2。提交代码在异步返回后用最新版本补字段，自动核查型要求在 V2 被算作满足。绑定核查发起时的要求版本；V1 报告仍应可查，V2 保持待核。需真人认可的要求另有独立关口。 [报告合同](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/packages/contracts/src/modules/acceptance.ts#L55) · [异步查询及写入](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/modules/acceptance/src/service.ts#L185) · [计分条件](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/modules/acceptance/src/state.ts#L61) · [复验](验证/验收要求与版本.mjs.txt) · [验收决定与要求版本](审查底稿/验收决定与要求版本.md)

### P1　已经改到明天的任务仍在今天执行

调度器预取同页任务。第一项等待期间，把第二项改到明天；旧页仍触发它，插件随后关闭这个一次性任务。修复交付前的身份与到期时间复查，并让插件只结算它实际接受的那次登记。验两项顺序、真实执行次数、未来登记和历史。 [批次投递](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/scheduler/src/due-registry.ts#L313) · [插件消费](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/schedule/src/plugin.ts#L40) · [收据与停用](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/schedule/src/wakeup.ts#L91) · [重登](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/schedule/src/own-scheduler.ts#L179) · [定时任务改期与结果](审查底稿/定时任务改期与结果.md)

### P1　清理预览和最后删除的范围可以不同

工作记录设置先显示项目 A 的清理预览。改成全部项目后，新预览尚未到达，旧按钮就能提交新范围。隔离数据库中，B 的两条记录也被清掉。把确认绑定到已显示的范围、日期、种类和数据版本；另外按用户所在时区计算日期边界。 [范围及按钮](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/workbench/src/browser/work-records/dialog.ts#L42) · [执行](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/workbench/src/browser/work-records/page.ts#L96) · [预览提交条件](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/workbench/src/browser/work-records/page.ts#L228) · [本人及事务入口](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/observation/src/management-actions.ts#L114) · [清理确认与当地日期的隔离实测](验证/清理确认与当地日期.log.txt)

### P1　本人选区中的小数和负数进入提案后改变含义

决定 91、R4。正常选区“3.5 毫米”“-5 °C”分别在持久化目标提案中变成“5 毫米”“5 °C”。结构化列表或段落负责区分步骤，保留每段原话；另设可编辑标题。回归直接比较草稿重开的内容，包含小数、负号、换行和日文数字标点。 [片段决定](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/goals/src/fragment-offers.ts#L21) · [提交内容](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/goals/src/fragment-offers.ts#L55) · [已有用例](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/tests/contextual-fragment-offers.test.ts#L25) · [运行记录](验证/目标与多段标题独立复核.log.txt)

### P2　模型没有交出结构化结论，业务仍会采用

R3、决定 90。推荐器已请求 schema，缺少 structured 时仍从正文片段提取 verdict。另一路定时任务顺次解析两次正文首行，能改变重要性和未读标记。由功能主人注册真实汇报工具，推荐只消费通过校验的 value，普通文本原样保留。混合语言说明、重复旧标记和无调用都不能产生采纳决定。 [判定与采用](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/automation-recommender/fit.ts#L84) · [缓存](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/automation-recommender/index.ts#L129) · [归属消费](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/sessions-ports.ts#L403) · [扫描器](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/agent-host/src/kept-json.ts#L11) · [原生提示与模型提交](审查底稿/原生提示与模型提交.md)

[定时任务首行协议及真实写入](验证/定时回合正文和未读.log.txt) · [模型工具回执及委派正文](审查底稿/模型工具回执与委派正文.md)

### P2　模型能看到工具的插件出身

R1。Agent Host 的工具发现和详情两次投影都传 official，R1 只允许界面显示这项标签，TOL-17 旧验收仍要求把它给模型。两份同能力、不同出身的插件会产生不同模型输入；实际选择是否改变尚缺模型对照。两处共用模型端投影，保留用户能核对来源的界面。 [TOL-17 的原验收](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/specs/post-anticorruption-roadmap/reference/batches/62.md#L44) · [R1 和例外](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/specs/hardcoding-remediation/spec.md#L79) · [网关投影](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/agent-host/src/adapters/prologue-action-gateway.ts#L58) · [第二处](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/agent-host/src/adapters/prologue-action-gateway.ts#L475)

### P2　未申明预算的请求仍受宿主固定时钟限制

R2、R8。Agent Host 读取模型列表时另设固定墙钟和响应大小上限，持续收到内容也不能续期。按实际已声明的预算或可调静默看门狗处理，调用方取消仍要生效。区分已批准的物理极限与平台私设的业务上限；R8 要在保留处注明相应依据。 [运行实现](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/agent-host/src/model-list.ts#L77) · [调用方](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/model-provider-list.ts#L82) · [既有盘点](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/specs/hardcoding-remediation/inventory.md#L104)

### 跨包重复与可扩展性

内置、创作台和外装插件已能按 UUID 使用共同的 PartitionPluginAssembly。但外装应用在 Manifest 声明独有页面后，SDK 可以识别，Host 的 matchPageRoute 仍只给它 shippedParts()，显示处理器又查内置名单。新增一项同类外装页面原本只需更新作者自己的 manifest、页面及处理器。现状还要求改宿主，这是公开能力缺口。修复时让匹配、完整页和片段都从当前分区的可见安装取声明；保留安装实例、成员和拒绝检查。 [SDK 匹配器](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/packages/plugin-sdk/src/page-routes.ts#L160) · [宿主实际提供的清单](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/page-routes.ts#L9) · [插件装配与作者](审查底稿/插件装配与作者.md)

同一非文本文件的内联分流在工作台和成果主人分别以 6,291,456 与 6,000,000 字节判断，区间内的普通文件被发往错误入口。另有回环判断、外部来源分页、语言/日期、表单原话和 DOM 刷新的跨处比较，详录保留每个消费者、边界值和是否应共用。界面预提示和执行前核权有各自用途，合并规则时保留两个实际检查位置。 [页面路径选择](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/workbench/src/browser/knowledge/import.ts#L55) · [owner 门槛](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/modules/artifacts/src/artifact-original-store.ts#L16) · [导入时间](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/modules/artifacts/src/artifact-document-import.ts#L165) · [版本比较](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/modules/artifacts/src/service.ts#L320) · [界面刷新与焦点](审查底稿/界面刷新与焦点.md)

### P1　离线恢复中途失败会留下混合的活动 Home

让第二个文件写入遇到普通磁盘错误，restoreHomeSnapshot 返回失败；活动目录中第一个已经是快照版，第二个暂时缺失。恢复前的两份原件都仍在保留目录，再次尝试恢复也能成功。先使整组恢复可恢复、再开放正常读取；测试中分别重开活动库与保留目录，核对旧版、新版及失败回执。 [恢复决策 18](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/specs/slimming-and-unified-permissions/spec.md#L784) · [逐项先移原件](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/home-backup.ts#L395) · [清暂存和释放所有权](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/home-backup.ts#L425) · [保留原件目录](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/home-backup.ts#L446) · [磁盘错误与再次恢复的实测](验证/Host材料暂存与快照故障.log.txt) · [恢复顺序与保留目录](逐项问题与验证.md#part-123)

### P1　撤回的补充仍会进入 Coding 下一轮模型材料

补充仍应按 withdrawn 供本人回看。standingSupplements 已正确排除它，但同次启动的 earlierWordsMaterial 仍将它编入此前原话。共用包含回执状态的原话选择入口，使本轮与后续全部模型材料尊重撤回。保持证据可由本人回看，断言截获的下一轮模型材料未含撤回正文，并有未撤回同文对照。 [输入约定](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/specs/ai-input-receipts/spec.md#L207) · [宿主保留回执与原文](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/agent-host/src/adapters/prologue-inputs.ts#L46) · [两套材料筛选](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/coding/src/history-digest.ts#L55) · [有效补充](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/coding/src/history-digest.ts#L122) · [下一轮原话的装配入口](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/plugins/native/coding/src/start-round.ts#L338) · [两份模型材料的对照](逐项问题与验证.md#part-108)

### P1　用户要求清除数据后，观察记录清理失败仍可能收到完成回执

卸载的在线与离线宿主都能吞掉观察主人报告的错误；其他步骤成功时，Runtime 清除 pending。按生产流程可推出条件性假完成；未将这条完整失败链作为实测事实。清理错误必须回到卸载主人，重试仍使用本次明确的数据处置选择。日常记录器的故障隔离继续保留。 [两个入口](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/observation-host.ts#L54) · [在线入口](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/observation-host.ts#L255) · [卸载结算](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/packages/plugin-runtime/src/index.ts#L585) · [观察与清理](审查底稿/观察与清理.md)

### P1　评测将没有判定方法的要求计为通过

对同一非空样本设置两条语义相反的文字准则，两条都被记为 passed。明确要求证据和人工判断的对照分别得到 failed、unknown。缺少可执行判据时保留未知，需要语义判断的走有版本的结构化评分器；保留原始记录，按准确的 requirement 和 expectation 身份回读一次人工复查的范围。 [可选条件合同](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/packages/contracts/src/services/evaluation.ts#L96) · [准则默认结果](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/evaluation/src/rules.ts#L635) · [复查覆盖](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/evaluation/src/store.ts#L125) · [复查目标](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/horizontal/evaluation/src/store.ts#L507) · [评测裁定与判断版本](审查底稿/评测裁定与判断版本.md)

### P2　部署环境可能压过人已选好的服务连接

R5、R7。继承特定环境变量的 Host 中，Functions 选择来源与执行连接、判断服务读取配置都优先进程值。桌面壳会重建环境，所以影响取决于实际启动方式。将当前连接和显式部署覆盖的来源交给连接主人表示，使用合成的两套配置验证 UI 选择和执行目的地一致。 [发现和执行](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/judgment-rules-host.ts#L100) · [凭据与配置](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/judgment-rules-host.ts#L127) · [Contextual](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/local-host/src/contextual/contextual-http.ts#L152) · [服务优先级](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/modules/judgment-rules/src/service.ts#L251) · [模型适配与输入原件](审查底稿/模型适配与输入原件.md)

### 权限、后台与桌面

UPS 持有 grant 和撤权通知。Kernel 在动作结算前重查，委托目录在异步返回前也有检查；多个订阅者之一抛错时，其余撤权通知仍应送达。隔离权限矩阵 13/13 通过。各业务写入点仍需具体看是否使用这条链，尤其是撤权后立刻重新授权、复用在途结果与退出收尾。C-01 至 C-12 的来源、拒绝与证据限度见权限底稿。 [统一权限](审查底稿/统一权限.md) · [会话连接与目录归属](审查底稿/会话连接与目录归属.md) · [矩阵原始输出](验证/权限矩阵-T0.log.txt)

后台搜索发现目录本身可以启动插件。旧搜索刷新在项目关闭之后才取回 owner，把只为 Todo 到期而唤醒的分区变成普通打开，Pages 与 Schedule 随之启动。本地 Host 已观察到实例状态。收窄 discover 入口或在任何会启动其他实例的操作之前复核原唤醒资格；正常打开仍要能刷新。 [搜索与休眠](审查底稿/搜索与休眠.md)

界面和原生应各验自己的结果。工作流列表收到另一项工作流的变更时会丢掉未改按钮的键盘焦点；日程快记输入区域重建后，草稿和选区在对照中仍被恢复。Rust 启动时重建子进程环境，Swift 的识别错误在两个出口呈现不同结果，均有具体语句。普通无头浏览器、语言绑定和临时套接字不足以验证真实中文组字、连续听感或实际桌面设备。 [界面刷新与焦点](审查底稿/界面刷新与焦点.md) · [桌面与Swift](审查底稿/桌面与Swift.md)

### 依赖与装配边界

受控 Prologue 包的结构化结果校验以 JS 引用相等判断非标量枚举；合法的 JSON 对象重新解析后引用不同，插件 schema 允许的对象枚举能被实际 SDK 拒绝。需在受控上游按 JSON 值语义修复并重跑真实 Work 的适配入口；组件审查不包含换包授权。原生协议与提交工具协议应共享同一独立预期。另有上游内建工具参数处理及包内事件理由已核见详录。 [受控SDK结构化周报](审查底稿/受控SDK结构化周报.md) · [公开子路径与工具合同](审查底稿/公开子路径与工具合同.md) · [真实分发包的工具事件](验证/Coding旧整批回执与供应包核对.md)

## 四、具体处置

按依赖顺序拆分以下修复。当前审查授权为只读，以下为建议的 PR 边界和验收口径。

| 顺序 | 负责模块与边界 | 验收办法 |
|---|---|---|
| 1 | Form、Dataset、灵光各自修源端移除事务。Placement 传递同一份移动凭据 | 目标接收后在源端新增一份已回执的子记录，完成或重试移动，两库重开仍可按原 ID 找到；重复交付保持幂等。 |
| 2 | Artifacts 先修原件接收与可用状态，再由同步复制器修未知扩展删除；Cognia 单独对齐引用合同 | 对小/大原件下载并比字节；旧客户端删除已知行后新端仍有扩展；六个以上合法引用全部抵达。 |
| 3 | Pages、资料库及输入组件先修每个字段的脏状态；Goals 修提案保真，modules/acceptance 绑定发起核查时的要求版本 | 两窗交换保存先后、未输入直接退出、异步切语言、原话含小数及多行。按公开读口核验版本、撤销和用户实际可见内容。 |
| 4 | Observation 绑定清理确认的范围，卸载路径保留待重试状态；Scheduler 与 Schedule 分别校验投递、结算 | 变更预览范围或时区后等待新确认，失败重开可重试；改期或撤权后不发生旧业务写入，新授权不复活旧轮次。 |
| 5 | Agent Host 统一结构化成功与失败；Schedule、PPT、Sessions 各自取得本领域工具回执；运行时目录去掉模型端出身字段 | 原生 schema 与提交工具两种协议都核验 value。正文用日文、额外说明和旧格式引用，取消与坏输出均保留诊断。 |
| 6 | 宿主和 SDK 修外装路由、同一能力两套名单与阈值，之后改模板和作者手册 | 换未内置 UUID，走脚手架、安装、发现、打开页面/片段的实际路径。既有 R8 合法例外旁注明 C/L5 或决定出处。 |
| 7 | 各功能主人补实库行为回归。CI、治理与手册另交一份小改动 | 保留拒绝、副作用计数、分页和重开断言；源码正则、零例绿和任意字数上限有行为用例承接后再退役。 |

插件作者应从 `skills/molis-plugin-dev/` 得到“声明页面 → 验证 → 预览 → 正常安装”的一条路径。第 3、22、89 行等手册链接指向已不存在的章节，具体应保留的九处内容及其现行入口列在作者底稿。旧规格应在原编号就近写明被哪项决定取代，再保留历史固定引用。同一份授权决定不应在 README、模板与排期各抄一份。 [插件装配与作者](审查底稿/插件装配与作者.md) · [开发指引与一次性试用](审查底稿/开发指引与一次性试用.md) · [根测试的独立预期与真实装配](审查底稿/根测试的独立预期与真实装配.md)

## 五、验证与未决项

| 证据层 | 本次实际得到的结果 | 能说明的范围 |
|---|---|---|
| 同提交源码 | 使用完整 SHA 的 Git 树和独立工作树，包登记及两个生成投影检查通过。核对三个受控归档摘要、手写补丁和实际安装入口。 | 支撑源文件、函数和注册关系定位；扫描无法替代按分支阅读。 |
| 本机 T0 | 项目规定 Node 24.15.0、pnpm 11.9.0，独立树离线锁定安装与定向构建。仓库运行器复跑 observation-layer **24/24**、scheduler **2/2**、question-rules-consistency **2/2**。cloud-im-search **1/1**、权限矩阵 **13/13** 也在隔离环境执行。 | 原有断言全部通过，新增定向问题仍可出现。权限矩阵用真实策略与 SQLite、夹具化部分 Host 环境；详细明细区分了每一条 C 约束。 |
| 隔离行为 | 真实 Host 与 SQLite 验讨论缓存，Worker 和登录租约是夹具。观察的游标、密封、关闭与重开使用生产 owner。受控时序核到期回调次数，另以完整本机 Host、Todo、Pages、Schedule 核单插件唤醒与旧搜索的交错。无头 Chrome 用生产渲染函数检查两处焦点。模型合同和推荐只注入本地值。Pages 标题用生产保存函数和内存 SQLite，Node **24.19.0**，编辑框与 HTTP 为夹具。Workflows 的换行使用固定树规则函数，Node 24.15.0。 | 不涉及外部账号、真实模型、真实云写入。Pages 的版本差异明确保留。模拟流程的通过不能说明发布产物的双窗体验。 |
| 本机 T1/T2 | 未运行整套 `pnpm t1`，本机未运行 Full 14 分片。早期定向缺少 evaluation 或 Host 内置 driver 产物时有失败；补齐同一树的构建后再取上述通过结果。仓库运行器另遇过缓存写权限问题，获准写专用树的忽略缓存后定向复跑通过。 | 无本机整体验收结论。权限矩阵包装器在预留环回端口时曾被沙箱拒绝，13/13 来自仓库允许的直接 T0 入口。 |
| merge_group CI | Verify 成功，Linux 安全分片、产品子集、build、login 和检查成功。macOS 与 Rust/Swift 在该次运行跳过。 | 可归属本 SHA 的合并队列工程证据。 [运行记录](https://github.com/molis-ai/molis-work/actions/runs/48596532845) |
| push CI | 整次运行 cancelled。macOS 2/2 成功，1/2 取消；Verify 因 `SECURITY_INVARIANTS_MACOS_RESULT=cancelled` 以 1 退出。其余 Linux 安全/产品作业及 Rust/Swift 成功。 | 此次 Verify 没过。未取得该 macOS 分片中某条产品断言失败的证据。 [运行记录](https://github.com/molis-ai/molis-work/actions/runs/48599965372) · [同提交逐作业](同提交CI作业.tsv) |
| Full、Visual、发行物与本人 | 未找到该 SHA 的 Full / Visual 通过记录。没有发布、签名或公证验证，没有最终桌面安装包、双设备、VoiceOver、中文输入法、真实模型效果或本人验收。发行政策另记有公证配置前置条件。 | 专用无头浏览器的节点/焦点读数属工程证据。产品实操和本人验收均无本轮结论。 [发行政策](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/docs/releases/POLICY.md#L71) |

本机定向验证以 Node 24.15.0 和隔离 Home 为主；Pages 早期核验使用 Node 24.19.0，见上表。部分探针断言的是已观察到的错误行为，退出 0 表示成功观测到该行为。修复后的回归应断言正确的最终状态和副作用次数。测试集合、需求编号对应及 CI 实跑分别取证。 [同一提交的逐作业记录](同提交CI作业.tsv) · [测试集合](测试集合.tsv) · [需求编号实际输出](需求编号与测试引用.txt) · [各批命令、日志、环境限制及失败尝试](源码审查阶段报告.md)

Prologue 归档重建核对了 876 个成员及整包字节。另两份供应包逐项核过来源和入口；Search Evidence 有四份分发文件未由该来源构建重现，静态依赖闭包未到达对应运行文件，保留可复现构建差异。没有把这些历史供应归档的测试成绩计为 Work 当前产物通过。 [供应归档与历史对象](审查底稿/供应归档与历史对象.md) · [依赖入口核对](验证/三份外部包入口与依赖.tsv)

仍需裁定的是规则确有冲突的地方，例如每日上报字节配额与全库磁盘限额能否同时保留；历史设计稿、最新决定、生产拒绝以及选择不同规则的代价已单列。工程证据不能量出实际用户遇到故障的频率，真实费用、输入法、连续读屏、双设备合流和本人使用感受需要相应环境和本人验收。 [观察数据与清理证据](审查底稿/观察与清理.md) · [桌面与 Swift](审查底稿/桌面与Swift.md)
