# BL-w0p-locales-and-prompts-split

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-w0p-locales-and-prompts-split | 工作台主词典 `apps/workbench/resources/locales/{en,zh,ja}.json` 按领域和插件拆开；内置提示词（`apps/local-host/src/agent-definitions/builtin-*.ts`）与 `tests/prompt-registration.test.ts` 的清单改为各包自己登记 | [决定 86](../post-anticorruption-roadmap/reference/decisions.md#decision-86) ② 的 `W0-P`（`P0-B`），[决定 114](../post-anticorruption-roadmap/reference/decisions.md#decision-114) ④ 单列 | 未实现 | 原先和别的公共合同一起记在 `W0-P`，不属于哪一步，没有人认领 | 无。不挡任何一步，`126-2` 也不等它 | 中 | 执行会话待分配 |

开两张小 PR，各做一件，挑合并少的时候合：2026-12-22 核对，主线上 7 天里有 88 次提交改过中文主词典，拆的时候最容易和别人撞。已经自带词典的插件和组件板词包不用再动。
