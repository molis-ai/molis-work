# BL-partition-library-old-open

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-partition-library-old-open | 分区库现在有新旧两套打开：新的是 `packages/storage` 的 `openPartitionLibrary` 与 `createLibraryPool`（池按所属 Home 登记，`releaseHeldHomeSqlite` 一并关掉）；旧的是 `apps/local-host` 的 `openPartitionPluginLibrary` 与 `PartitionPluginAssembly` 自己的空闲关闭（`partitionLibraryPath` 已随第 113 批 S 线按 UUID 命名库时删除，路径只剩 contracts 的 `pluginLibraryPath` 与 storage 的 `pluginLibraryFile` 一条；`plugin-sandbox-partition-library.ts` 已随 X-2a 删除）。宿主调用点换到新原语后，旧的一半连同它的空闲计时整删，只留一条打开链。 | 方向审阅第一轮 12-01 第 15 条（#2424）；[113.md 存储原语下沉](../post-anticorruption-roadmap/reference/batches/113.md) | 明确后续做 | #2424 只加原语，调用点归 X 线 | X 线接调用点（波 3） | 高 | X 线换调用点；S 线删旧的一半并核对没有第二套打开 |
