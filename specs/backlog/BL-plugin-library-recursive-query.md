# BL-plugin-library-recursive-query

分组：7. 平台与架构 / 插件运行与安装

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-plugin-library-recursive-query | 递归查询照拒（S-59）现在只管项目库：每个插件的语句都过 `pluginStatementGuard`，`recurses`（`packages/plugin-runtime/src/project-database-statements.ts`）看到 `RECURSIVE STEP` 就拒。插件自己的 Home 库与分区库没有这道检查（`check: () => {}`），一句跑不完的递归查询会卡住宿主，只能强制退出重开（用户第 72 条）。第 113 批 X-2a 退役旧沙箱子进程以前，外装包在这两种库里靠子进程到时被杀；现在外装包与自带插件同一种结果。要做的是把同一个 `recurses` 检查对 Home 库与分区库也开，所有插件同一条，只更严 | [#2574](https://github.com/molis-ai/molis-work/pull/2574)（统筹裁定 2026-12-04） | 明确后续做 | X-2a 只做宿主合流，统筹定不在该 PR 扩检查范围 | 无 | 中 | 插件运行时（执行会话待分配） |
