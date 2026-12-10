# BL-b44c-cleanup

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b44c-cleanup | 第 44C 批收尾复查剩下的三件（其余已在 bl-cleanup-batch 清掉或已不存在）：① `apps/local-host/src/web-assets.ts` 的 `SURFACE_CLIENT_PATHS` 与 `PLATFORM_SURFACES` 重复——静态资源门禁 `scripts/gates/page-assets-measure.mjs` 从它的路径字面量发现要量的文件，要先把发现器接到同一登记（改门禁，先问）再删副本；② 服务连接的图标仍经全局 `installConnectorMarks`（`apps/local-host/src/workbench-renderer.ts`），应随 `ConnectorDirectoryEntry` 走；③ 调用次数——「设置 › 服务连接」一次 GET 把同一项目开两次（`web-catalog-settings.ts` 的 `projectDirectory` 与 `plugin-connection-slots-http.ts` 的 `pluginSlotRows`），`artifacts.import.sources`（`artifact-library-http.ts`）每次重复读集成登记与连接视图，改前先实测次数 | [44C 收尾检查](../post-anticorruption-roadmap/reference/batches/44c.md#batch-44c-closeout) | 未实现 | ① 要改门禁；②③ 需要跨包改读取路径，不属小修 | 无 | 低 | 执行会话待分配 |
