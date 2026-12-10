# S-partition-wake-scope

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-partition-wake-scope | 第 110 批 110-2 ④：云同步的发现与接收不唤醒休眠分区——不打开分区运行时、不启动该分区的插件实例或监督器；休眠分区里的插件与醒着的一样参与同步，收到的改动直接写进分区自己的库，并把该分区的总览标为待刷新。外装插件的同步校验代码按插件只载入一次（共用扩展宿主里的被动实例，不属于任何分区、不跑 `start`），不按分区唤醒 | `apps/local-host/src/runtime-sync-discovery.ts`（醒着的分区只经 `withExistingProject` 观察，休眠的走 `passivePartitionSync`，每次操作只开该分区的库）；`apps/local-host/src/partition-platform-services.ts`（同步写入标总览 `dirty`） | `tests/security-invariants-partition-wake-scope.test.ts`「S-partition-wake-scope discovery and a received change reach a sleeping partition without opening it or starting its plugin」 | 真实双设备与正式云端的往返不在本机验证 |
