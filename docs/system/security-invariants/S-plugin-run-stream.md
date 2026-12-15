# S-plugin-run-stream

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-plugin-run-stream | 插件页只能跟随本插件自己会话里的一轮（91-2）：会话的项目、插件、安装与本人都要与页面授权一致，这一轮要属于这条会话，否则拒绝且一帧不发、不挂监听。开流前与每一帧发出前都重核页面授权；授权撤回、切换账号或页面关闭即断流，不发 `end`，并摘掉对这一轮的监听。慢页面不排队，读完后下一帧带上自上一帧以来的全部变化。 | `apps/local-host/src/plugin-run-stream.ts`；`apps/local-host/src/plugin-page-http.ts`；`packages/contracts/src/services/agent-host-run-stream.ts` | `tests/security-invariants-plugin-run-stream.test.ts`「a round of another plugin, installation, person or project is refused before anything is sent」「a withdrawn page ends the stream without end, and a slow page gets one frame with everything since its last」「a page follows its own round: the whole view, then changes, then end; every frame is checked first」 |  |

页面一侧（`apps/workbench/src/browser/plugin-frame/run-stream.ts`）只把帧套到已有视图上；帧里只有发布视图里本来就有的内容，不带会话之外的东西。
