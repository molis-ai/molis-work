# BL-studio-sandbox-fixed-versions

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-studio-sandbox-fixed-versions | Studio 隔离测试沙箱里试不了固定版本和发布 | [第 111 批 111-3b](../post-anticorruption-roadmap/reference/batches/111.md#batch-111-item-3b) | 未实现 | 沙箱只给插件 `services.ui` 和 `services.database`（`apps/local-host/src/plugin-studio-sandbox.ts`），声明了发布的插件在 Studio 里启动就缺 `services.fixedVersions`；作者手册已写明改用 `molis-work plugin dev` 和 `examples/plugin-sample` 试 | 无 | 中 | 插件平台维护人 |
