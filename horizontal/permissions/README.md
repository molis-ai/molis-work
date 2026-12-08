# 项目审批

项目审批拥有平台可信决定记录与项目审批规则。合同见[授权需求 §3.6](../../specs/agent-approval/spec.md#36-可信决定)。

## 开发要求

The permissions page supplies its authenticated caller to `listGrants`. Each page checks direct human access and binds its opaque cursor to the reader and filters.

- 负责：已提交的本人决定、项目审批规则、版本与原记录引用。
- 负责（113-3）：统一权限服务 `createPermissionService`，即合同 `UnifiedPermissionService` 的唯一实现。长期授权存在 `permissions` 库，并在内存里建索引，`check` 同步判定、不碰盘。宿主才知道的事经构造期端口回答：`host`（`PermissionHost`：启用状态、插件安装授权里持有的 Manifest 许可、需要碰文件系统的地板）和 `callEnded`。修改权 `asset:edit:<种类>:<id>` 默认只放本人与本人授予的调用方；种类在 contracts 的通用表 `ASSET_MANAGE_PERMISSIONS` 里有管理许可时（现只有判断规则 → `functions:manage`，用户决定 #103），持有该许可的已启用插件也放行（`via: manage_permission`），在启用与明确拒绝之后、默认拒之前判。同一位置还有一张通用表 `ASSISTANT_ON_REQUEST`：本人开口要助理做的、表里给该种类列出的作用（现只有记忆的 `destructive`，即抹掉一段内容，用户决定 61 与 2026-12-05 答复「助理直接抹」），只对 `assistant` 主体、只在调用所在空间放行（`via: assistant_on_request`），插件、工作流、MCP、任务等其他主体照旧拒。判定顺序、写方法只认本人、接线计划见 [接线与授权写入者](../../specs/slimming-and-unified-permissions/permission-wiring-and-grant-writers.md)。写入是一笔事务：中途失败整笔回滚，内存索引标为过期、下次从库重读；撤权通知只在提交之后发。宿主里的唯一实例由 `apps/local-host/src/permission-host.ts` 构造（P3 第一刀），只在宿主内部用，不交给插件、不进公开合同。没有 Home 的宿主（开发者入口、独立评审、不带 Home 的 MCP 服务）用本包的 `memoryPermissionDatabase()`：同一张表放在内存里、宿主关闭即没，规则与地板不变；库由本包开，App 组装层不直接碰 `node:sqlite`。
- Turned off stays off (batch 113 P3, U8): when the person turns off local file or network access, a held platform service (`service:*`), or one single action (`action:<capability_id>`) through `patchToggle`, it is stored as an explicit deny in the same `permission_grants` records, not a separate ledger. Only that item is refused; every other action in the space still passes on `scope_default`, so it never becomes a per-item allowlist. Uninstall, reinstall, re-enable and install consent do not clear it; only the person turning it back on (`ui_toggle`) lifts it and returns to the space default. Only the person writes it (C-05): AI, plugins, MCP and workflows are refused and store nothing.
- 不负责：业务对象、待审版本和物化结果。这些事实由动作提供方保存。
- 公开入口：`@molis-ai/molis-work-service-permissions`。项目库结构随宿主项目库基线创建。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`。
- 不变量：
  - 只接受 Host 已核实的项目、动作、安装、入口和操作者。决定记录与业务写入共用项目库事务。
  - 同步记录与入口审计字段均不能签发许可。
  - 决定的业务结果只按提供方 Manifest 同步集合里的 `approval_outcomes`（结果所在分区、表与列）由平台自己读、算摘要并冻结在决定记录上（`outcomes.ts`，第 44B 批）；不跑插件代码，同步时按同一摘要核对。
- 改动后必跑：`node scripts/run-tests.mjs --jobs 1 tests/project-approvals.test.ts`。
- 相关手册：[合同变更](../../docs/system/CONTRACT-CHANGES.md)、[可信决定](../../specs/agent-approval/spec.md#36-可信决定)。
