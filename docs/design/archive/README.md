# 设计原型历史归档

这里保留仍被引用的设计决定、方案取舍和当时的验证记录。旧稿里的“现在”指当时的版本。现行界面查[统一设计指南](../DESIGN.md)与[实现入口](../README.md)，新原型用[共享实件](../kit/README.md)。

- 按[决定 60](../../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-60)收拢的[原型源码与旧工具](https://github.com/molis-ai/molis-work/tree/a45ddf09fc5b826d17470e7ace38be54c9bc9469/docs/design/archive)可在 `a45ddf09fc` 查阅。
- [早期界面研究与旧壳层方案](https://github.com/molis-ai/molis-work/tree/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/design/archive)已移出当前工作树，包括 2026 年 9 月的设计研究、项目入口、沉浸工作台、Frame 容器、Goal 节点展开、目录插件列表和 Pages 与助理切片。工作台骨架的后续选择见[第七版外壳](../whole-product/README.md#shell-cards)。
- [Jelly 日历旁显示当天内容](https://github.com/molis-ai/molis-work/blob/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/design/jelly-slim/README.md)和[待办详情页](https://github.com/molis-ai/molis-work/blob/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/design/todo-detail/README.md)的定样说明留在 Git 历史。现行页面见 [Jelly](../../../plugins/native/jelly/src/browser/views.ts) 和[待办](../../../plugins/native/todo/src/browser/page.ts)。

## 归档清单

- [目录实现片与指定文件夹片定样（第 05 批）](05-materials-directories/README.md)（`05-materials-directories`）
- [原型共用的组件板实件](_catalog/README.md)（`_catalog`）
- [14 · 外观选择与应用规则定样（原型）](appearance-selection/README.md)（`appearance-selection`）
- [连续对话与后台任务定样](assistant-background-tasks/README.md)（`assistant-background-tasks`）
- [助理卡片规格板](assistant-cards/README.md)（`assistant-cards`）
- [第 39 批：权限选择、授权管理与审批来源](authorization-review/README.md)（`authorization-review`）
- [基础首页定样](basic-home/README.md)（`basic-home`）
- [06 批 · 项目资料与文件阅读](batch-06-materials/README.md)（`batch-06-materials`）
- [能力包：定样（路线书第 09 批 9-11）](capability-pack/README.md)（`capability-pack`）
- [35-2 · Coding A 期定样（命令与说明文件、图片、代码理解工具、写后检查与格式化）](coding-daily-basics/README.md)（`coding-daily-basics`）
- [33 · Coding 任务与环境恢复定样（环境、预算与重试、重启后接着做、本轮结果）](coding-env-recovery/README.md)（`coding-env-recovery`）
- [12 · Coding 执行定样（目录、规则和模式、恢复、计划卡与任务板）](coding-execution-states/README.md)（`coding-execution-states`）
- [Coding 样张共用框架](coding-frame/README.md)（`coding-frame`）
- [组件板实件：docs/design 原型共用](component-board/README.md)（`component-board`）
- [Folio 配色定样（第 16 批）](folio-baseline/README.md)（`folio-baseline`）
- [智能呈现：四种基础形态定样](intelligent-surfaces-forms/README.md)（`intelligent-surfaces-forms`）
- [33-2 · 材料核对、改范围与 Coding 一轮里的材料（定样）](materials-recovery/README.md)（`materials-recovery`）
- [molis-work-onboarding](molis-work-onboarding/)（`molis-work-onboarding`）
- [按需帮助定样（第 03 批交付项 2）](on-demand-help/README.md)（`on-demand-help`）
- [第 38 批 · 采用插件配置](plugin-settings-adoption/README.md)（`plugin-settings-adoption`）
- [没有 Goals 的项目：新项目首屏与移除、加回（第 44 批定样）](project-without-goals/README.md)（`project-without-goals`）
- [风险插件：定样（路线书第 17 批）](risk-plugin/README.md)（`risk-plugin`）
- [角色作用范围：定样（路线书第 36 批第 1 项）](role-scope/README.md)（`role-scope`）
- [「这条规则在别处改过」定样（第 05 批 N14）](rule-stale-reload/README.md)（`rule-stale-reload`）
- [定时任务能读的数据：定样（路线书第 18 批 P1）](schedule-task-grants/README.md)（`schedule-task-grants`）
- [服务与模型连接：定样（路线书第 13 批）](service-connections/README.md)（`service-connections`）
- [第 61 批定样：服务差异、默认网页搜索、推荐及采用](service-coverage-automation/README.md)（`service-coverage-automation`）
- [外部会话来源差异与接入边界：定样（路线书第 34 批）](sessions-34/README.md)（`sessions-34`）
- [外部会话：定样（路线书第 22 批）](sessions-sources/README.md)（`sessions-sources`）
- [写自己的技能：新建、修改和「改一份我的」的定样（路线书第 41 批第 2 项）](skill-authoring/README.md)（`skill-authoring`）
- [技能的生成、试用、比较、采用与恢复：定样（路线书第 42 批）](skill-improvement/README.md)（`skill-improvement`）
- [技能包：安装预览、启用和管理的定样（路线书第 08 批）](skill-packs/README.md)（`skill-packs`）
- [技能选用：选用解释、改选与停用的定样（路线书第 41 批）](skill-selection/README.md)（`skill-selection`）
- [Molis Work 高保真交互原型](soft-workbench/README.md)（`soft-workbench`）
- [59 · Coding 子任务入口补充定样](subagent-entry-59/README.md)（`subagent-entry-59`）
- [58 · 子任务对话定样](subagent-interaction-58/README.md)（`subagent-interaction-58`）
- [统一输入框定样](unified-input/README.md)（`unified-input`）
- [卸载后留下的项目（第 27 批 · BL-915，已完成）](uninstall-retained/README.md)（`uninstall-retained`）
- [Work Brief 首页与简报核心：定样（路线书第 19 批）](work-brief-core/README.md)（`work-brief-core`）
- [事项线：方向原型](work-line/README.md)（`work-line`）
- [事项线第一片定样（第 32 批）](work-line-32/README.md)（`work-line-32`）
- [工作记录：定样（路线书第 21 批）](work-records/README.md)（`work-records`）
- [工作台导航、布局与个人插件入口：定样（路线书第 07 批第 1 项）](workbench-navigation/README.md)（`workbench-navigation`）
- [资料、目录与工作台：定样（路线书第 03 批·第一块）](workbench-shared-paths/README.md)（`workbench-shared-paths`）
