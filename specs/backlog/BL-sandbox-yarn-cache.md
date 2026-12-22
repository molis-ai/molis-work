# BL-sandbox-yarn-cache

分组：9. 平台小项与工程流程 / Prologue 上游

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-sandbox-yarn-cache | Yarn 1 在命令沙箱里装不了依赖：它的缓存 `Library/Caches/Yarn` 里自带 `node_modules` 目录，而沙箱把工作区以外的 `node_modules` 一律设为只读。npm、pnpm、pip 已用真实包装通。另外，包里带 `key.pem` 这类受保护名字时，Yarn 和 Bun 会整个失败 | 115-2 换包后的真实安装，2026-12-22 | 缺陷 | 要改 Prologue：声明过的缓存目录里的 `node_modules` 放开写。随下一次换包一起做 | 下一次 Prologue 换包 | 低 | 待认领 |
