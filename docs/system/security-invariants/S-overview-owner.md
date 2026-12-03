# S-overview-owner

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-overview-owner | 宿主读插件自己库里的总览表（`molis_overview_rows`）时，“这一行是谁的”只由“读的是哪个分区的哪个安装的库”得出：行里任何像身份的内容（另加的 `partition_id`、`install_id`、`plugin_id` 列等）一律不信，冒充别的插件、别的安装或别的分区的行仍记在真实主人名下，不会出现在被冒充者的分区里。总览表是插件自己申报的表（判据：不带宿主填写的可信列），插件可写；可信身份由宿主在派生时按库填写 | `horizontal/search/src/overview.ts`（`OverviewService.refresh`、`storedRow`、`checkedColumns`）；`packages/storage/src/adapters/overview-index.ts`（`replace`） | `tests/partition-platform-services.test.ts`「113 item 20 S1 S-overview-owner a row in a plugin's own overview table naming another plugin, installation or partition is still held under the library it was read from」 | — |
