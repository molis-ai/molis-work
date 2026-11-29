# BL-home-sandbox-library-removal

分组：7. 平台与架构 / 插件运行与安装

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-home-sandbox-library-removal | 连根删掉签名包的 Home 库与 Home 执行器里跑签名包的整段：`home-plugin-executor.ts` 里 `execution === "sandbox"` 的各分支（Home 沙箱库、沙箱自有文件、图片与模型派生、卸载删库、`commitDatabaseUpgrade`）、`plugin-sandbox-home-library.ts`、Home 库升级恢复（`installed-home-upgrade-recovery.ts`、`upgrade-home-database`）、公开合同里留存种类 `home_library`、安全底线 S-91 及其测试（RAC-240..246、`tests/sandbox-home-schema.test.ts` 里只服务 Home 库的用例）、设置页对应文案。第 109-3 批起 Home 只跑创作台与置物架两个平台入口，签名包只在分区运行、分区拒绝 Home 库，这条路已无人走；第 109 批起读包时即拒收声明 `databases.home` 的签名包（沙箱清单按合同重建，形状比对不过） | 第 109 批独立评审 F3，用户 2026-11-29 定（[第 109 批](../post-anticorruption-roadmap/reference/batches/109.md)） | 明确后续做 | 范围含退役安全底线 S-91 与改公开合同，用户定交第 113 批（体验瘦身）连根删 | 无 | 中 | 插件运行时的维护人 |
