# BL-command-path-sandbox-start

分组：9. 平台小项与工程流程 / 测试

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-command-path-sandbox-start | 核实命令测试与浏览器并行时的沙箱启动失败，确保能区分拒绝执行和沙箱未启动。保留 S-38 的查找规则和全部安全断言。 | [#3402 原始安全分片](https://github.com/molis-ai/molis-work/actions/runs/50251151998/job/154988442847) | 已知缺口 | Linux 下 bwrap 为 Chrome 临时套接字创建父目录时收到只读错误，命令未输出 OUTSIDE。并发清理是否相关尚未确定。 | 无 | 中 | 运行环境与测试工具（执行会话待分配） |
