# BL-test-memory-install-records

分组：9. 平台小项与工程流程 / 测试

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-test-memory-install-records | 内存数据库测试结束后工作树不应留下 `:memory:-plugin-installs`。验证测试并行时各自隔离。 | `tests/artifacts-platform-provider.test.ts`、`apps/local-host/src/plugin-install-records.ts` 和 `home-plugin-store.ts` | 已知缺口 | 两次分段验证后观察到同名文件。内存标识被当作路径后拼接后缀，具体写入进程待核实。 | 无 | 中 | 测试工具与存储（执行会话待分配） |
