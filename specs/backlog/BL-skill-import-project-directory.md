# BL-skill-import-project-directory

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-skill-import-project-directory | 从项目目录导入技能（`skills.import.preview@1` 的 `project_directory` 来源，现在以 `skills.import_source_unavailable` 拒绝）。用户 2026-12-09 定：用系统的目录选择器给一次性授权，只读，只对这一次导入有效，不借插件安装的目录授权。接上来源、只读授权目录之内，并补拒绝测试 | [技能包 spec](../skill-packs/spec.md) §9 2026-11-08 用户定 ②；用户 2026-12-09 定 | 明确后续做 | 第 08 批不做：读取授权的来源要先定；现已定 | skill-packs 的导入（08-8） | 中 | 技能包维护人，导入（后续批次，执行会话待分配） |
