# Placement

**白话：** 一个对象放在哪里（个人空间或某个项目）、谁能看到、和哪些工作有关，以及怎样移动、复制、转成别的内容。它不理解对象是什么，对象的正文和是否存在总是向所有者读。

**类别：** 平台产品服务（[系统架构 §3](../system/ARCHITECTURE.md)）。「移入项目时去掉指向该项目的『用于项目』关联」「位置变动只对本机用户开放」「找不到分为已删除和暂时读不到」是跨插件的产品策略，放在这里；但放置不拥有任何插件的业务事实，也不改写插件的数据。位置暂不变动，仍在 `horizontal/placement`。

**提供：**

- 系统动作（提供方 `system.placement`，Host 装配在 `apps/local-host/src/placement-actions.ts`）：`placement.describe`、`placement.spaces`、`placement.related`、`placement.locate`、`placement.link`、`placement.unlink`、`placement.move`、`placement.copy`、`placement.convert`、`placement.create`、`placement.attach.targets`、`placement.attach`。
- 位置与访问范围的描述、用于项目的关联、Goal 资料的绑定、来自与复制自的来源记录。
- 移动、复制、转成：经插件声明的放置协议动作（输入输出类型 `PLACEMENT_MOVE_INPUT_TYPE`、`PLACEMENT_COPY_INPUT_TYPE` 等，定义在 `packages/contracts/src/platform/placement.ts`）和工作流内容站的 `receive`，不在 Host 或服务里认识任何具体插件。
- 移动后的位置索引：旧引用经它找到新位置。

**技术状态：** `{home}/placement/placement.db`（版本 1，建库代码在 `apps/local-host/src/placement-actions.ts` 的 `PLACEMENT_BASELINE`）：Context Ledger Module 的表（`modules/context-ledger`，关联以 `ObjectRef` 记录）加一张 `placement_titles` 缓存，只存最近见过的标题，用于对象被删或读不到时仍能说出它叫什么。

**不拥有：** 对象的正文、存在与否和业务规则（所有者）；挂接的事实（声明「挂到…」关系的主人插件）；权限的授予和可信身份（动作服务与各入口的授权）。改变位置与访问范围的动作只对本机用户（`user` 受众）开放；读取描述的动作（`placement.describe`、`placement.spaces`、`placement.related`、`placement.locate`、`placement.attach.targets`）对 `user` 和 `agent`（助理、Agent）开放，创作台生成的插件也看得到（受众规则 `actionReachesAudience`，在 `packages/contracts/src/platform/actions.ts`：声明了 `plugin` 受众，或对 `agent` 开放且没有 `plugin: false`，撤不回的除外），工作流不在其内。

**当前来源与 Goal：** `horizontal/placement`（`PlacementService`），Host 装配 `apps/local-host/src/placement-actions.ts`，页面传输 `apps/local-host/src/placement-http.ts`，浏览器端 `apps/workbench/src/scripts/client/placement.ts`。需求与语义见 `specs/archive/work-placement/spec.md`；写放置协议见 [`skills/molis-plugin-dev/placement.md`](../../skills/molis-plugin-dev/placement.md)；搜索结果与放置怎样配合，见 [CALL-CHAINS §7](../system/CALL-CHAINS.md)。

**已知的边界问题：** 放置的规则和对多个插件的编排放在横向服务里，关系事实已经经 Context Ledger 写入 Module 分区，没有私有表。N-03 决定「代码不搬、写清边界」；放置协议的生产方目前都是构建期插件，还没有 Runtime 插件的停用、卸载、升级用例（见 [PLUGIN-PLATFORM §9](../platform/PLUGIN-PLATFORM.md)）。


## Copying a local project into a personal space

Open Sync settings in the personal space to copy a project from the local space. Create team projects directly in the team space. The copy flow asks each installed portable owner for the saved records in the chosen project and resolves its declared references. Preview reports counts by owner, serialized JSON bytes, and deduplicated stored original bytes. The optional live cloud quota is an estimate for later sync. Local copy still works offline or over quota.

The target project remains hidden while owners assign new identities and prepare content. Owners write their own records and local sync journals. After those writes, the Host checks the current account, source membership and the grants actually used. It publishes the selected projects in one catalog transaction. A repeat of an already completed operation reads the receipt directly. Directory authorizations, active terminals and account connections stay in the source space. Enabled plugins without a currently usable portable owner are reported separately.

The project owner forks long-term guidance and every revision under new IDs. The permissions owner copies project-default approval rules and their recorded states. Object-specific scopes and signed decisions stay with their source identities. A retry of a staged copy must find the same owner data or report a collision. The target has its own sync journal and obtains no source grants.

A fixed version can carry producer-owned references. The source partition routes version projection through the installed producer’s collection under its original project and publisher binding. Only one collection may claim a version. The Artifact owner retains the immutable chain and computes the new payload digest. Recheck target installation and grants at the publication transaction, including after waiting for another owner.
