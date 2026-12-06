# 方向审阅 · #2622（B1，`claude/b1-coding-library` @ `47c87906de`）· 12-04

**结论：方向对。** 没有必须改的；有三条建议，一条要和 #2628 对齐。Coding 从 `databases.project` 搬到 `databases.partition`，概览行进了自己的库，走的是 §3.1「全员统一独立分库」这条路。插件事件按分区转投是通用机制：不点名任何插件，自带插件和外装包都经 `ensureProjectPlugins → startGroupInstance → instanceObservers`（`apps/local-host/src/project-plugins.ts:297,401,453`）进同一条接线，没有只给内置插件的分支。`offer` / `observeAccepted` 只挂在 `PluginEventBus` 这个类上，没进 `PluginEventBusApi` 合同，插件够不到。

## 必须改的

无。

## 建议改的

1. **事件转投是「多实例」的补偿层，长期应是一个分区一条总线**
   - 现在：同一分区的每个实例各建一个 `PluginEventBus`，它们共用同一份事件日志（`plugin-platform.ts:291`，每个 `createPluginPlatform` 都 `new PluginEventBus`）。`joinPartitionEvents`（`project-plugins.ts`，新增 WeakMap `partitionEventBuses`）在内存里把它们串起来，一个实例收下的事件再 `offer` 给其他实例。
   - 为什么提：§1.1 铁律 7 ② 和 §3.1「全仓仅留唯一 `PartitionPluginHost`」的终态是一个分区一套宿主，事件总线是 §1.1 铁律 6 ① 列出的平台原语，应该一个分区只有一个。现在是「N 条总线 + 中转」，属于铁律 9 说的绕层；用户也确实选了 A 这种平台通用修法，作为过渡可以接受。
   - 长期形状：总线归分区（按「日志库 + 分区」只建一个），实例只往上面登记订阅者，不再互相转投。请写手在正文写一句：这层中转在 113 内哪一步、随哪项（单一 `PartitionPluginHost` / 单扩展进程收口）收掉；如果确定长期保留多实例，也写明理由。
2. **和 #2628 各自在同一个文件里新建了一份「本分区在跑哪些平台」的登记**
   - #2622：`project-plugins.ts` 的 `partitionEventBuses`（按库、按分区记总线）；#2628：同一文件的 `serving` / `servingProjectPluginPlatforms`（按库、按分区记平台，`p3` 分支 :140-150）。另外已有 `currentProjectPluginPlatforms`。这是同一件事的三份内存登记，两条 PR 合起来时还会文本冲突。
   - 长期形状：一个分区的实例集合只登记一处（在创建实例时登记、停止时移除），事件中转和权限服务的「在跑的插件」都从这一处读。建议统筹让后合的那条并进先合的那份。
3. **库文件名还是 `coding.db`（按 store 名）**：正文已说依赖 #2614（删 store_name、按 UUID 命名库），合 main 后要核一下 Coding 的库落在 `<partition>/libraries/<plugin_uuid>.db`（§3.1、§3.2「独立库 = `<partition>/libraries/<plugin_uuid>.db`」），文档 `docs/system/HOME-DATA.md`、`plugins/native/coding/README.md` 里写的 `coding.db` 也要跟着改。

## 看不清、需要写手说明的

- `plugins/native/coding/src/plugin.ts`：注释写「只有运行中的实例同步，被动路径（`partitionSync`）不带 Coding」。这是 Coding 自己的选择（被动路径没有它要用的 agent 服务），属于插件自主，不算平台特例。但请写手确认：平台的被动同步路径对 Coding 有没有按插件名跳过的代码；如果是靠 Manifest 声明不参与，那就没问题。**待核实。**
- 撤掉 `services.overview` 后，`plugin-overview-service.ts` 和 `packages/contracts/src/platform/plugin-overview.ts:177` 仍写着「给把数据放在分区主库的插件用」。Goals、Feed、Inbox、Schedule 还在 `databases.project`，所以现在还不是死代码；等它们也搬走，这个服务和合同就要一并删掉。建议正文挂一句「随最后一个 `databases.project` 插件搬走时删」。
