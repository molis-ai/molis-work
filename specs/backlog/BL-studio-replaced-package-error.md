# BL-studio-replaced-package-error

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-studio-replaced-package-error | 创作台在打包期间更换构建目录时，应拒绝打包并准确报告变更，避免误导用户重新构建。 | `tests/plugin-studio-build.test.ts` 中的 3b 安装场景 | 已知缺口 | 并行运行时偶见 package_unbuilt，预期 package_changed。两者均拒绝，单独执行未复现。需区分未构建与目录替换时的读取失败。 | 无 | 中 | 插件创作台（执行会话待分配） |
