# S-account-environment-isolation

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-account-environment-isolation | 本机账号环境切换（ENV-12/13）：源码启动器共用固定回环端口并显式选择 dev/test，禁止生产环境源码直启；切换环境生成新凭据作用域并保留原环境 Home 文件，旧进程的浏览器附着票据、回调与在途租约均被拒绝，环境与启动参数不从 HTTP 请求取得。打包测试安装版（`Molis Work Test`）从打包选择锁定独立 Home（`installed-test`）、桌面应用标识、账号与同步源，Web/MCP/CLI 入口均忽略调用进程的 `MOLIS_WORK_HOME`/`MOLIS_WORK_ACCOUNT_CONFIG` 覆盖，绝不串连生产 `~/.molis-work`；升级跳过共享常驻服务注册 | `apps/local-host/src/active-release-profile.ts`、`apps/local-host/src/product-home.ts`、`apps/local-host/src/installer/runtime-payload.ts`、`apps/local-host/src/installer/home-launcher.ts`、`apps/local-host/src/mcp-server.ts`、`apps/local-host/src/cli-project.ts`、`apps/local-host/src/runtime-context.ts`、`apps/desktop/launchers/mcp/server.ts`、`apps/desktop/launchers/web/server.ts`；桌面壳 `apps/desktop/adapters/tauri/src/web_service.rs` 与启动脚本 `scripts/start-account-environment.mjs`、`scripts/environment-properties.mjs`、`scripts/environment-session.mjs` | `tests/security-invariants-account-host.test.ts`「S-unified-account-host WUA-04: owning Host close cancels an in-flight account fetch and refuses its late successful response」「S-unified-account-provider-callback WUA-14: callback refuses unknown attempts, foreign origins and non-navigation inputs before contacting Auth」；`tests/personal-http.test.ts`「ASR-02/03 web login binds the installation account and stale browser cookies never select another account」；`tests/environment-properties.test.mjs`「ENV-12: a local environment switch」「ENV-04: a bound loopback port」 | `tests/release-profile.test.mjs`「V2-03: source and installed Work use distinct loopback clients and validate sync targets」「ENV-13: packaged test runtime isolates MCP, CLI, and Host home resolution from ~/.molis-work」 |

## 前提：一个 Home 同一时刻只服务一个当前账号

权限服务里的记录（已存的长期允许、拒绝、个人空间的跨空间勾选）不按账号再分一层，靠的是这条前提：一个 Home 同一时刻只有一个当前账号在用，另一个账号的请求不会同时落到同一份个人空间与权限记录上。代码位置（`apps/local-host/src/space-web-server.ts`）：

- 143–166 行 `settleAccount`：换账号时先关掉上一个账号的同步与全部页面服务，再为新账号打开；新账号的租约生效后才算就绪。
- 189–201 行 `selection` / `surface`：每个请求按它自己的账号算出个人空间；不是当前那一个的，以 `SPACE_CHANGED` 拒绝。
- 270–274 行：页面服务记下的每个使用者都要租约仍有效、且仍是同一个个人空间，否则不再算数。

这条前提一旦变化（同一 Home 同时服务多个账号），权限记录要先按账号分开，再放开并发。
