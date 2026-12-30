# 项目有运行中的终端时保持唤醒

> 归档（2026-12-29）：已完成并合入 main（[#4613](https://github.com/molis-ai/molis-work/pull/4613)）。

第 103 批的[休眠条件](../../post-anticorruption-roadmap/reference/batches/103.md)包括运行中的终端。隔离项目从角色页启动本地进程后，将空闲时限设为零调用现有休眠检查。第一次检查因仍有请求而返回，第二次在进程还可交互时关闭了项目。角色和助理的终端由本机宿主管理，插件的后台工作清单不包含这些进程。

在现有空闲检查中用项目目录的终端归属和当前 Home 的终端宿主核实进程是否仍存活。只查当前项目，不打开另一个库。已结束进程的记录、其他项目和未绑定项目的终端都不应阻止休眠。保留原有十分钟空闲期限、任务检查、关闭和重新打开路径。无需写新状态或更改启动权限。

用 `tests/security-invariants-plugin-terminals.e2e.test.ts` 从角色页启动隔离进程，检查运行中不能休眠、输入和重新连接仍可用，停止后项目可以休眠。另跑 `tests/local-host-close.test.ts` 和 `tests/coding-background-tasks.test.ts` 检查并发关闭和后台活动。
