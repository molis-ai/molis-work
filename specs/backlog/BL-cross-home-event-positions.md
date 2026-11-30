# BL-cross-home-event-positions

分组：7. 平台与架构 / 插件身份与事件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-cross-home-event-positions | 第 109 批起安装表在 Home（`plugin-runtime.db`），插件的事件位置（`plugin_event_cursors`）仍在项目库、按安装代次记。项目库换了 Home 打开时（示例填充用一次性宿主和临时 Home、同步、恢复），新 Home 重新安装、发新代次，库里旧代次的位置成为孤儿行：投递与恢复都按代次读，没人读它；新代次从事件日志当前末尾开始，不重放、不重复写入。第 113 批唯一 UUID 身份改造替换安装代次时，跨 Home 的事件位置应延续而不是清掉，届时一并定；109 不加清理接口（到时是死代码） | 第 109 批 full-suite 第二轮分诊（`tests/plugin-event-recovery.e2e.test.ts`，`apps/local-host/src/demo-seed.ts`、`packages/plugin-runtime/src/events.ts` 的 `#cursor`），统筹 2026-11-29 定（[第 109 批](../post-anticorruption-roadmap/reference/batches/109.md)） | 明确后续做 | 安装代次这套由第 113 批的唯一 UUID 身份整体替换 | 第 113 批唯一 UUID 身份改造 | 低 | 插件运行时的维护人 |
