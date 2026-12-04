# BL-b44c-cleanup

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b44c-cleanup | 第 44C 批收尾复查（合入后）找出的小修，随下一批的小修子分支做：① 变多余没删——`settings-address-params.ts` 的 `GLOBAL_SETTINGS_QUERY_EXTRAS`／`SETTINGS_ADDRESS_HASHES` 只是 `PLATFORM_SETTINGS_QUERY`／`PLATFORM_SETTINGS_HASHES` 的别名（工作台入口还在导出），`hostQuestionTypes()` 只复制 `QUESTION_CARD_TYPES`，`RuntimePluginDirectory.entry()` 没人调用，`web-assets.ts` 的 `SURFACE_CLIENT_PATHS` 与平台页面登记重复；② 一件事写了几份——`modules/shelf` 的 `SHELF_PLUGIN_ID` 改从 contracts 取 `PLATFORM_RECEIVE_STATION`，主线接收站标题由客户端走三语词表、服务端不给 `manifest.name`；平台页面程序地址（`ui-host/platform-surfaces.ts`、`characters/client-path.ts`、工作台 `platform-surfaces.ts`、`web-assets.ts`）只从 `PLATFORM_SURFACES` 推，`plugin-workbench.ts` 读 `client.path`，搜索行字段与插件统一；工作台四处平台服务 id（`PLATFORM_KEYS`、`PLATFORM_PURPOSE`、`settings-connectors.ts`、`PLATFORM_MARKS`）收成一份导出；SDK 的两个租户来源函数（`oauthTenantOriginUnder`、`oauthTenantSiteOrigin`）合并或写清差别，catalog 的 `targets.ts` 改用 `connectorGatewayBase`；图标随 `ConnectorDirectoryEntry` 走、不经全局 `installConnectorMarks`；③ 调用次数——「设置 › 服务连接」一次 GET 把同一项目开两次（`web-catalog-settings.ts` 的 `projectDirectory` 与 `plugin-connection-slots-http.ts` 的 `pluginSlotRows`），`artifacts.import.sources` 每次读三遍集成登记、两遍连接视图，`studio-images.ts` 每次按角色调用都 `inspect` 一遍（等画完的轮询里也是）；④ 残留厂商名与过时注释——`connector-account-actions.ts` 的「与 GitHub 的授权范围」、`connector-cli-actions.ts` 的「Microsoft Graph」、`oauth.ts`／`connector-oauth-declarations.ts` 引用已删的 `salesforceOrigin`、`connector-api-oauth.ts` 的「dedicated flows (Gmail, Notion)」、`platform-settings-registry.ts` 注释里过时的文件:行号；⑤ 组件板文案里的真插件名（`catalog-composer`、`catalog-skill-packs`、`catalog.language` 的 Coding、Todo、Pages 等），随第 109 批搬 Coding 时换；⑥ 旧代码：`settings-renderer.ts` 外观页的 `currentLocale() === "zh" ? "zh" : "en"` 二元分支（日语落到英文），`IntegrationRegistry.restore()`／`disable()` 只有测试在用 | [44C 收尾检查](../post-anticorruption-roadmap/reference/batches/44c.md#batch-44c-closeout) | 未实现 | 批次已合入，按[执行手册](../post-anticorruption-roadmap/reference/batch-runbook.md)第九节第 6 条随下一批小修做，不开合后审计 PR | 无 | 中 | 执行会话待分配 |

### 44C 本地复验

①② 的平台登记、资源地址、置物架标题和 Sessions 接收职责见[44C 整改记录](../post-anticorruption-roadmap/reference/batches/44c.md)。⑤ 的独立标本在普通词包与组件板按需词包均使用虚构名称。按需词包的中文、英文、日文分别位于 `apps/workbench/resources/locales/catalog/`；安装权限标本和使用帮助标本的三语短句来自上一层目录。与 [#2343](https://github.com/molis-ai/molis-work/pull/2343) 同步时按词条核对相同示例，直接打开 `/__ui/catalog` 看页面实际使用的文案。第 109-2 批继续负责 Git、Diff 与 Coding 正式功能的迁移。

① 所列 `RuntimePluginDirectory.entry()` 已清理。`offering()` 由连接设置实际使用。⑥ 的 `IntegrationRegistry.restore/disable` 仍是宿主包导出的 JS 与类型接口，其仓内直接消费者为接口测试。内置集成和签名集成分别经 `enable`、`attach/detach` 运行。

① 的资源地址副本仍有消费者。静态资源门禁从 `web-assets.ts` 的路径字面量发现应实量的文件，Host 用 `Record<PlatformSurfaceClientPath, true>` 校验两项都齐。实际测量已覆盖角色与会话的新地址。将静态发现器接到同一登记后，才可删除这个副本。Sessions 登记 `accepts_objects: false`，首次展开读取自己的会话；对象放置交给声明接收站的主人。[发现器](../../scripts/gates/page-assets-measure.mjs) · [会话登记](../../packages/ui-host/src/platform-surfaces.ts)
