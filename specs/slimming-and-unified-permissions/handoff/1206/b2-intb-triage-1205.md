# B2：INT-b 红项在「#2625 + 最新 main」上复现不了（1205）

分支 claude/b2-run-undo，head 62de45342b = #2625 f93aebccb2 + merge origin/main 8ea6c7aa66（无 rebase）+ merge:regenerate 重生的 action-undo 快照。本机 Node 24.15，一次一个文件：

| 文件 | INT-b | 本机 |
|---|---|---|
| coding-memory-learning（MEM-V0-C2 进程中断那条） | 红 | 15/15（合 main 前 f93aebccb2 上也 15/15） |
| workspace-plugin-graph | 红 | 5/5 |
| home-library-declaration | 红 | 1/1 |
| coding-subject-source | 红 | 3/3 |
| project-plugin-startup | 红 | 6/6 |
| coding-companion-stages | 红 | 10/10 |
| plugin-route-operations | 红 | 4/4 |
| plugin-compatible-recovery-http | 红 | 2/2 |
| shelf-coding-results-platform | 红 | 2/2 |
| home-background-completeness | 红 | 2/2 |
| plugin-remove-reach | 红 | 2/2 |
| plugin-upgrades | 红 | 8/8 |

共同点：INT-b 里几乎都是 Coding 插件（4195638c-…）起不来——`plugin.executor_failed`、「插件 4195638c… 没有声明项目库」、Home 库声明多出 `coding`、MCP 找不到 `coding.search.entries`、重启页面拿到的是工作台 HTML 而不是 503。#2625 没改 Coding、插件库声明或装配；#2627（x/113-x3-packages）改了 `apps/local-host/src/home-side.ts` 等 101 个文件，框区分支从它切出。建议转 X 线在 #2627 / 框区分支上复跑这些文件。
