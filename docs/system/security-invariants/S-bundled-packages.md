# S-bundled-packages

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-bundled-packages | 应用自带目录的每份包必须是普通文件，文件名匹配清单 UUID。列出包只读取数据。列出后内容改变时，旧摘要无法进入安装预览。安装后依安装记录读取原先确认的内容。 | `apps/local-host/src/bundled-packages.ts`、`apps/local-host/src/plugin-install-service.ts` | `tests/security-invariants-bundled-packages.test.ts`「S-bundled-packages a bundled file changed after listing」「S-bundled-packages lists ordinary content packages」「Home and project retain the prior package across restart」「S-bundled-packages an uninstalled bundled UUID」 | |
