# BL-code-package-terminal

分组：7. 平台与架构 / 插件运行与安装

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-code-package-terminal | 让装进来的代码包也能用 `services.terminal`（声明 `terminal:run`），与自带插件同一条（S-103 现写「暂时」）：现在代码包的 Manifest 声明 `terminal:run` 在读包时被拒（`apps/local-host/src/plugin-package.ts` `refuseTerminalDeclaration`），起服务前再拒一次（`apps/local-host/src/plugin-terminal-service.ts` `pluginTerminalFor`）。放开时安装确认单单列一行「会在你电脑上运行程序」（[总规范 §5.9][SLIM] 第 69 条），两处拒绝改为查这项授权；终端仍由宿主起（命令 `shell: false`、环境净化，C-06 不变），ExtensionHost 里的代码只经宿主给的服务用。随它改 S-103 与用例 | [#2574](https://github.com/molis-ai/molis-work/pull/2574) 评审 §二.4（2026-12-04）；第 113 批批次页「安装确认单还没问的两类本机同意」② | 明确后续做 | 第 113 批 X-2a 只做宿主合流，补平能力不在该 PR | 统一权限服务（`113-3`） | 中 | X 线 |

[SLIM]: ../slimming-and-unified-permissions/spec.md
