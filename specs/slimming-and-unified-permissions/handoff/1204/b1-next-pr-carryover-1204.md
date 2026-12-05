# B1 下一个 PR（Shelf 那步）顺手带上 · 12-04

来源：统筹对 #2605 第三次复看（39c743d9f4）「可入队，无必须改」。不为它们动 #2605 的头。

1. `packages/plugin-sdk/src/page-drafts.ts` `#put` 的注释还写「Handed at once」，读在途时的写已改成等读到后再写，注释改准。
2. `words` 只防了 `globalThis.t` 缺失，没防 `t.text` 缺失，补上（仍显示键名、不抛错）。
3. `tests/plugin-sdk-page-drafts.test.ts` 补三类用例：
   - 缺 `t` 时 `update` 重做与 `restore` 不 reject；
   - 读在途时打字的顺序；
   - 读悬着不回时的表现。
4. DraftStore 基线为 `STALE` 时现在不发 CAS，非表单键的这次写，框内 flush 看不到。改成也发一次必然换不成功的 CAS，让框内的账能记到。来源：#2609 安全评审，统筹 12-04 转来，未证实有插件走到。
- 和 #2609 的先后：谁先就绪谁先合。若 #2609 先合，merge main 时 skills 三份的文本冲突用 #2609 的说法，并结清 BL-idle-draft-view-still-kept。
- 不归 B1：「读在途 + 打字 + 正好离开页面」那个极小窗口，归 U 线的框内 flush 小 PR。

## 排期（统筹 12-04，#2605 入队后）
- 下一刀：Coding 搬进自己的库（Shelf 之后那一刀，按原排期），等 #2605 合入后开工；上面 1–4 条随这个 PR 带上。
- 登记的后续：Feed 行在规则被删后加「重新选规则」入口与更醒目的样式。#2600 合入后做，截图发统筹审。

## 进度（B1 写手，12-04 晚）
- 分支 `claude/b1-coding-library`（从 #2605 头起）：Coding 搬进 `libraries/coding.db` + 上面 1–4 条已做，未提交。
- 平台改动一处：`plugin-sync-sections.ts` 不带分区列的表按库绑定的项目（`sync_context.project_id`）读，不再查主库的 `project_root`（插件自己的库里没有这张表）。Goals/Feed 的无根表语义不变。
- 测试改动：PLIB-04 第三例改用 Feed 的表（Coding 已不在项目库）；AP-06 改用 Schedule 当「主库插件」；codingView 夹具从 Coding 自己的分区实例取页面、测试端口带 `membersWithoutCatalog`。
- 等：#2600（Feed「重新选规则」）、#2609（skills 说法）、#2614（删 store_name）合入后 merge main。

## 进度（B1 写手，12-04 夜）
- 已提交：b0932b4b7c（Coding 搬库 + carryover 1–4）、bbaca494fd（事件按分区投递，统筹选 A）、47c87906de（merge origin/main，page-drafts 冲突取本分支的超集版本）。均未推送。
- 事件改动：`PluginEventBus.offer/observeAccepted`（共享核心）+ `project-plugins.ts` 的 `joinPartitionEvents`。新增 PEV-X01..X04（tests/plugin-events.test.ts）；coding-session-follow 9/9，断言没动。
- 重新启用的现状（PR 正文要写明）：同一安装停用期间发布的事件，重新启用并 resume 后会从自己的游标补读到（同实例内本来就是这样，跨实例一致）。重装是新世代、新游标，不补。
- 观测覆盖：没有新入口、动作或后台任务，投递机制和原来同一条，不需要登记。
- 还在等：#2600（Feed「重新选规则」入口与截图）、#2609（skills 说法 + BL-idle-draft-view-still-kept）、#2614（删 store_name），合入后 merge main，然后开一个 PR。
