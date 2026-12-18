# BL-test-install-pty-permissions

分组：9. 平台小项与工程流程 / 测试

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-test-install-pty-permissions | 核对同一份安装第二次被判为 refreshed 的原因，确保安装测试和终端首次启动互不改动对方的输入。 | `tests/install.test.ts` 与 macOS 终端启动助手 | 已知缺口 | 并行时一次期望 unchanged 却得到 refreshed。执行权限计入摘要，终端可能补执行位。没有首轮摘要，因果待证。 | 无 | 中 | 安装与桌面（执行会话待分配） |
