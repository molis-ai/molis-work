# BL-project-delete-unindexed-child-sessions

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-project-delete-unindexed-child-sessions | 删项目后，没有自己索引的子任务会话还留在盘上。主工作区里只读、或没有可写目录的子任务，`horizontal/agent-host/src/adapters/prologue-run.ts` 不为它建 Host 索引（约 355–358 行在 `index.save` 前返回），只记在父索引的 `child_openings`；`removeProject` 只按 `ownedBy` 找到的索引清，父对话的 SDK 清除又不带子任务，所以这类子任务在运行时里的会话（任务说明、模型回复、读到的文件内容等对话记录与 Run 记录，加密存放；按工具配置不含命令回执和审阅，大段工具输出走 10 分钟回收）留着不删。影响：用户删了项目，这部分对话数据仍在本机盘上，是「删项目即删对话」承诺的缺口；量随子任务轮数增长，单条通常在 KB～MB 级，不占资源池。改法：`purgeConversation` 清父对话时，把父索引 `child_openings` 里没有自己索引的子会话一并取预览清除——预览按会话编号存进父索引（如 `purge_previews`），与父的一起先存后交，用 `previewPurgeMany`／`purgeMany` 一批清（大项目也避免逐个清的平方级扫描，一并改掉删项目逐条清）；交回存着的预览前核对 `preview.sessionRef` 与该会话编号一致，对不上报错、这一步留着。测试并入 `tests/prologue-resource-return.test.ts`：只读子任务随项目删除后 `sessions.open` 为空、别的项目的不动、清到一半停下用同一份决定清完 | [#2599](https://github.com/molis-ai/molis-work/pull/2599) 评审（统筹 2026-12-04） | 已知缺口 | 统筹倾向波 3 出口前修；换包 PR #2599 只改文档如实写明，修复单开 PR；旧代码同样不清，不是 #2599 引入 | #2599 合入 | 高 | 113 A 线 |
