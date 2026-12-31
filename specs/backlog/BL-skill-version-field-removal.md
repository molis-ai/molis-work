# BL-skill-version-field-removal

分组：7. 平台与架构 / 技能与能力包

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-skill-version-field-removal | 技能去掉版本概念的收尾核对（2026-12-31 复核：`packages/plugin-sdk/src/skill-declarations.ts` 的 `METHOD_KEYS` 已移除 `version` 字段，技能升级覆盖行为亦已在第 109 批完成；待核实 `apps/local-host/src/agent-definitions/` 升级后磁盘旧包留存与编辑并发版本校验文案是否仍有历史遗留需要收口） | 用户 2026-11-28 定（[第 109 批](../post-anticorruption-roadmap/reference/batches/109.md)；2026-12-31 复核校准） | 明确后续做 | 声明与 SDK 已无 `version` 字段，仅余磁盘旧包清理与遗留身份推算复核 | 技能编辑流程 | 低 | 技能与能力包的维护人 |
