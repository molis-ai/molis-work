# S-plugin-board-stream

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-plugin-board-stream | 插件页只能跟随本插件自己会话的任务板（91-2T）：会话的项目、插件、安装与本人都要与页面授权一致，否则拒绝且一帧不发、不挂监听。开流前与每一帧发出前都重核页面授权；授权撤回、切换账号或页面关闭即断流，并摘掉对这块板的监听。慢页面不排队，只拿最新一版。读不出板时发 `unreadable` 帧，不发一块空板。 | `apps/local-host/src/plugin-board-stream.ts`；`apps/local-host/src/plugin-page-http.ts`；`apps/local-host/src/plugin-page-authority.ts`；`packages/contracts/src/services/agent-host-conversation-board.ts` | `tests/security-invariants-plugin-board-stream.test.ts`「a board of another plugin, installation, person or project is refused before anything is sent」「a withdrawn page ends the stream, and a slow page gets the newest board only」「a page follows its own conversation's board: the whole board each time it changes; every frame is checked first」「a board that cannot be read says so instead of sending an empty board」「the plugin page guard admits the board stream request of an open page and nothing else on that path」 |  |

帧里只有这段对话自己的板：会话键 `molis-conversation:<id>` 由 Host 从会话号得出，页面给不出别的键。项目板不经这条流。页面一侧（`apps/workbench/src/browser/plugin-frame/board-stream.ts`）丢掉版本更旧的帧。
