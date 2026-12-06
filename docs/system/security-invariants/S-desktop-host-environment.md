# S-desktop-host-environment

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-desktop-host-environment | 桌面起本机服务时先清空进程环境（`env_clear`，C-06），只放回一份白名单：运行和起终端要用的 `PATH`、`HOME`、`USER`、`LOGNAME`、`SHELL`、`TMPDIR`、`LANG`、`LC_*`、`SSH_AUTH_SOCK`、`NVM_DIR`、`NVM_BIN`；D-19 要跟随的代理与证书 `HTTP(S)_PROXY`、`ALL_PROXY`、`NO_PROXY` 及其小写写法、`NODE_EXTRA_CA_CERTS`、`SSL_CERT_FILE`、`SSL_CERT_DIR`；`OLLAMA_HOST`；还有 Molis Work 自己的 `MOLIS_WORK_*`。名单只写在一处常量（`ALLOWED`）。App 启动时带着的其他变量一律不传给服务，包括密钥（`*_API_KEY`、`*_SECRET`）和让运行时加载代码的变量（`NODE_OPTIONS`、`DYLD_*`、`LD_*`）；从登录 shell 读到的值也要先过这份名单。由放变拒：从终端启动 App 时，环境里的 `TYPESAFE_API_KEY`、`CODEX_HOME`、`GH_CONFIG_DIR` 等不再经桌面带给服务（从访达打开本来就没有它们）；密钥在设置里填 | `apps/desktop/adapters/tauri/src/runtime_env.rs` 的 `ALLOWED`、`set_service_environment`（Rust 用例 `s_desktop_host_environment_c06_…`，`cargo test`）；起服务处 `apps/desktop/adapters/tauri/src/web_service.rs` | `tests/security-invariants-desktop-ipc.test.ts`「S-desktop-host-environment」 | - |
