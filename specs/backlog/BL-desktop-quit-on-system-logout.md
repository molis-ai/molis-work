# BL-desktop-quit-on-system-logout

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-desktop-quit-on-system-logout | 原说的「注销、重启或关机被 `NSAlert` 拦住」在现行代码里不会发生：Tauri（tao／muda）没有接 `applicationShouldTerminate:`，系统注销与应用菜单的 ⌘Q 都直接走 `NSApp terminate:`，不发 `ExitRequested`，所以 `request_quit` 和原生询问只在托盘「退出」等自己调 `request_quit` 的路径上出现（`apps/desktop/adapters/tauri/src/main.rs` 中 `app.run` 的 `ExitRequested` 分支）。该处注释「⌘Q and every other way out go through `request_quit`」与实际不符。**待定**：⌘Q 在有进行中的事时要不要也先问（D-40 B 的本意）。要问就得自己接 `applicationShouldTerminate:` 并分辨系统发起的退出（注销、关机时直接放行），否则维持现状并改正注释。注销行为未在真机上验证 | [#2034](https://github.com/molis-ai/molis-work/pull/2034) 第 25 批评审；2026-12-09 BL 复查改写 | 需要决定 | ⌘Q 是否询问属产品决定；`main.rs`、`runtime.rs` 正被 #2925、#2920 修改，定了再动 | #2925、#2920 合入 | 中 | F 轨（执行会话待分配） |
