# BL-feed-source-readd-replica

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-feed-source-readd-replica | 删掉的 Feed 来源再次添加后，同步副本一侧会怎样：`plugins/native/feed/src/store/sources-replication.ts` 的 `restore` 在另一台设备上把加回的来源落成什么样（墓碑 `_molis_work_lifecycle` 是否清掉；本地的游标、定时、账号是否沿用删除前那份）。要与本机 `source-service.ts` 的 `revive` 对齐：本机「连同本地历史删除」加回时游标、`last_sync_at`、`last_outcome` 归零；只删来源保留历史时游标照留。补一条「一台删、加回，另一台收到」的用例，结果不对就修 `restore`。 | 113 W2-G3 统筹复核 issuecomment-7350196368（第 6 条的同步副本一侧，不在 G3 补） | 明确后续做 | G3 只测了拉取同步（`service.sync`）一侧；副本一侧要看墓碑与本地字段的合并规则，范围另算 | 无 | 中 | B 线 |
