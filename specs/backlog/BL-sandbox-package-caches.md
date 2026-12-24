# BL-sandbox-package-caches

分组：9. 平台小项与工程流程 / Prologue 上游

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-sandbox-package-caches | 给命令沙箱单独的包缓存。`npx` 临时装工具、`pnpm dlx` 和 Yarn 1 都往自己的缓存里写 `node_modules`，沙箱把工作区以外的一律设为只读，所以它们在沙箱里用不了。npm、pnpm、pip 装到项目里已用真实包装通。包里带 `key.pem` 这类受保护名字时，Yarn 和 Bun 仍装不上 | 115-2 换包后的真实安装，2026-12-22 | 已知缺口 | 不能直接放开本人的共享缓存：命令改了缓存里的工具，本人之后在终端里跑 `npx` 就会执行改过的代码。要给沙箱自己的缓存目录，经 `npm_config_cache`、`YARN_CACHE_FOLDER` 和 pnpm 的缓存设置告诉包管理器 | 下一次 Prologue 换包 | 中 | 待认领 |
