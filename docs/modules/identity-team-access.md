# Identity, Team & Access

**定位：** User、Team、membership、role、grant 和 Access Decision 的唯一 owner。

**拥有：** 用户与 Team 身份引用、成员关系、Team Plugin 决策、Project 访问授权和审计来源。

**公开面：** 查询当前身份/成员/有效访问；管理 membership 与 grant；对指定资源和操作返回可审计 Access Decision；发布 membership/grant 变化事件。

**不负责：** 不保存 Project 内容、Plugin 私有数据、Secret 或 Goal/Artifact；不因为用户是管理员就自动公开 Personal 数据。

**当前状态：** 本机工作区模块 `modules/identity-team-access` 尚未建包（`absent`，占位包已删除）；云端团队项目访问与撤权版本（`server/src/team_access.rs`）、团队记忆（`server/src/team_memory.rs`）及宿主侧接入已在 `server/` 与 `apps/local-host` 实现（见[系统架构](../system/ARCHITECTURE.md)与[存储与交换](../platform/STORAGE-AND-EXCHANGE.md)）。Team/Server 产品行为与未完成项由[团队协作需求](../../specs/team-collaboration/spec.md)与[团队记忆](../../specs/team-memory/spec.md)维护（按项目明确共享，个人内容不自动公开，项目级查看／编辑／管理三档），云端计费接线与多端实机验收仍在后续阶段。
