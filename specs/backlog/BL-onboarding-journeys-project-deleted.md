# BL-onboarding-journeys-project-deleted

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-onboarding-journeys-project-deleted | 删项目时新建项目引导的暂存文件 `context-onboarding/journeys/<id>/` 不随项目删除。行的一半已由 S 线第 9 项结清：引导在登记里给 `forgetProject`，删项目时在 `home.db` 的一个事务里按 `json_extract(body, '$.project_id')` 删 `context_onboarding_journeys` 的行（用例 `tests/project-deletion-declarations.test.ts`）。终态：暂存文件随第 11 项进 Home 的 `blobs/`，行删了引用就没了，由 CAS 回收；不在宿主里为引导另写一步删目录。 | #2473 统筹评审（12-02）；S 线收敛清单第 9 项（统筹裁定只删行，文件一半挂第 11 项） | 已知缺口 | `forgetProject` 只删行；文件归 `blobs/` 的 CAS 原语，第 11 项才有 | S 线第 11 项（`blobs/` CAS 原语） | 中 | S 线 |
