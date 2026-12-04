# S-installed-database-upgrade

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-installed-database-upgrade | 装好的代码包换新版本时，平台不改它的库（项目库或各分区的独立库）：新版本声明迁移、同一库版本改了结构、迁移段不连续、换了库名、只称兼容却改了库，一律在停下现行版本之前拒绝，库、行、安装记录和现行版本原样不动、照常运行（第 113 批 X-2a：插件不设库升级，结构要变就作为新插件安装，决定 70）。 | `packages/plugin-runtime/src/plugin-database-version.ts`、`packages/plugin-runtime/src/index.ts`、`apps/local-host/src/installed-plugin-version.ts` |   | `tests/security-invariants-installed-database-upgrade.test.ts`「library is never changed by a new edition: every structural change is refused before anything moves」「library kept as it is moves to the new edition with its data」 |
