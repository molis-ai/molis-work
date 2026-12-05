# BL-startup-names-yarn-bun

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-startup-names-yarn-bun | C-06 名单里 Yarn 只列了 `YARN_YARN_PATH`、`YARN_RC_FILENAME` 两项，Bun 一项都没有（`packages/contracts/src/platform/local-process.ts`）。要逐项过一遍 Yarn Berry 的 `YARN_*`（插件、`.pnp` 加载、`YARN_GLOBAL_FOLDER` 等）与 `BUN_*`（`BUN_INSTALL`、`BUNFIG`、预加载），按「一启动就执行或加载代码」归 `launch`、「指到别处的配置或主目录」归 `redirect`，改名单时在 `docs/system/CONTRACT-CHANGES.md` 记一条 | [#2578](https://github.com/molis-ai/molis-work/pull/2578) 安全评审 | 已知缺口 | main 上已有、不是 D5-01 第 3 刀引入；这刀只按原范围分两组 | 无 | 中 | 113 N 线 |
