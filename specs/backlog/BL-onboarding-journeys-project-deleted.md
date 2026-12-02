# BL-onboarding-journeys-project-deleted

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-onboarding-journeys-project-deleted | 删项目时没有人清新建项目引导的整理记录：`home.db` 的 `context_onboarding_journeys`（主人 `apps/local-host`，`project_id` 在 `body` 的 JSON 里）与 `context-onboarding/journeys/<id>/` 暂存文件都不随项目删除，`project-deleted-owners.ts` 里没有这一项，代码里也没有删整理记录的语句。终态：`HomeTables` 登记加可选的 `forgetProject`，删项目按登记表在 `home.db` 的一个事务里逐主人清（取代每进一个主人就在 `project-deleted-owners.ts` 加一个 `purgeX`）；引导登记自己的 `forgetProject`（按 `json_extract(body, '$.project_id')` 删行），暂存文件随行一起删。 | #2473 统筹评审（12-02）；S 线收敛清单第 9 项 | 已知缺口 | #2473 只把表搬进 `home.db`，不改删项目的范围 | S 线第 9 项（`home.db` 原语按块名推广，同一 PR 加 `forgetProject`），第二组搬表之前 | 中 | S 线 |
