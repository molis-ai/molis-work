# BL-installed-cross-project-newer-version-approval

分组：7. 平台与架构 / 已装插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-installed-cross-project-newer-version-approval | 同一签名插件已在项目 A 装了 1.0.0，再在项目 B 装同一发布者的 2.0.0 时，确认安装（`POST <项目>/api/plugin-trust/install/confirm`）返回 500 `actions.execution_failed`「找不到此安装的批准记录，请先卸载并重新确认安装」，第二个项目装不上。原用例 `tests/generated-plugin-prompt-binding.test.ts` 的「BL-b47-prompt-register-newest-fallback a running version with no declarations takes back the whole registration」第 16 行就停在这一步（干净 main 上同样失败，只在 macOS 跑），后面要证的「跨项目运行时登记在用的最高版、新版停用后旧版收回整份登记、卸载前新进程读到的持久投影」都没走到；从哪次合并起红的没有二分：这条用例由 #2339（2026-11-26，修同一签名插件新版停用后 Prompt 列表回退）加进来时是绿的，之后改过安装生命周期、宿主与版本文件的合并依次是 #2345、#2346、#2361、#2371、#2444、#2456、#2466，红起点在这之间，因为它只在 Mac 跑、CI 从未跑过才没被发现；该文件在 Mac 上跑完进程不退出，挡着「darwin 专有测试进 CI」（用户 2026-12-02 同意），第 113 批 K2-a 把它删了。要做：查清跨项目装更高版本时批准记录按什么键找、为什么找不到；随单扩展进程按新的安装链重写这条用例（照原断言：两个项目、空声明的旧版与带提示词/角色/方法的新版、停用新版后计数归零、新进程读持久登记、卸载后为零），并确认进程能正常退出。 | 第 113 批 K1 复验（2026-12-02，干净 main 对照）；统筹 12-02 | 已知缺口 | 已装沙箱包运行时（`installed-*`）在波 3 整体换成单扩展进程，在旧运行时上修会白做 | X 线 `113-5` ② 单扩展进程 | 中 | X 线（波 3） |
