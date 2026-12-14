# 统一权限服务与项目审批

`@molis-ai/molis-work-service-permissions` 是 Molis Work 唯一的权限与可信决定服务层：一方面实现全仓唯一的 `UnifiedPermissionService`（`createPermissionService`，持久化于 `home/home.db` 的 `permission_grants` 表并在内存建立索引，供同步判定与撤权订阅）；另一方面拥有平台可信用户决定记录（`ProjectTrustedDecision`）与项目审批规则。

## `UnifiedPermissionService` 合同与裁决顺序

合同定义在 `@molis-ai/molis-work-contracts/platform/permissions`，宿主通过 `apps/local-host/src/permission-host.ts` 按运行环境构造实例（仅宿主内部使用，不交给插件；无 Home 的隔离入口使用本包 `memoryPermissionDatabase()`）。

### 唯一裁决顺序（`check(request)`，同步，首次调用和索引失效后可读库）

0. **硬安全底线（`C-02..C-07`、`C-11` 跨账号或未勾选跨空间）** → 拒绝。
1. **本人手动撤销 / 显式拒绝、插件已停用（`C-09`）、或向只读目录写入** → 拒绝；通过后，本人直接操作（`isDirectHuman`）放行（未确认的 `C-08` 不可逆操作除外）。
2. **已存长期授权（`permanent`）或行为即授权（`action_as_grant`）** → 放行。
3. **同作用域跨能力默认放行（`scope_default`）**：同一已启用分区内，插件、工具、技能与已连接 MCP 之间的 `read` / `local_write` 默认放行。
   - **A2 例外（`U-01`）**：同分区其他插件读取外部私密账号的 Feed 条目时，**不适用 `scope_default`**，必须显式声明 Feed 读取权限。
4. **目录两层轻模型与项目信任档位**：文件写入仅看项目文件夹是否已由本人设为可读写（`dir:write:<dir_id>`），只读目录一律拒写（`C-03`）；目录内命令按项目信任档位（`trust:workspace-auto` 放行，`cautious` 询问）。
5. **不可逆外部副作用（`external_send` / `destructive`，`C-08`）**：无第 2 步授权时触发审批，默认推荐长期放行。

### 关键语义规则

- **默认长期有效与卸载不清权**：除本人显式选「仅允许本次（`once`）」或手动撤销外，一切授权长期有效，跨会话、跨重启与跨升级保持。**停用与卸载仅撤运行期注册并触发 `onRevoked`（`C-09`），绝不清理 `UnifiedPermissionService` 的长期授权**；同 UUID 重装平滑续用。关闭 `local:*`、`service:*` 或单项 `action:*`，以及在「权限与放行」撤销其允许，均写为同键显式拒绝，仅本人重新打开开关（`ui_toggle`）才解除。
- **用户自有资产统一修改权 `asset:edit:<kind>:<id>`**：Skill、Character、Memory、判断规则与提示词（`EDITABLE_ASSET_KINDS`）彻底去版本锁、保存即生效，谁能修改统一查 `asset:edit:<kind>:<id>`：
  - 默认仅限本人与本人显式授予的主体；
  - 对 `ASSET_MANAGE_PERMISSIONS` 登记的资产（`judgment-rule` → `functions:manage`），持有管理许可的已启用插件可新建、修改、停用（`via: "manage_permission"`），删除仅限本人界面操作且正在使用的规则改成未填完时拒存；
  - 对 `ASSISTANT_ON_REQUEST` 登记的作用（`memory` 的 `destructive`，即 `memory.erase` 抹除敏感段），本人直接开口时仅对当前空间的 `assistant` 主体放行（`via: "assistant_on_request"`），插件、工作流、MCP 与委托子任务均拒绝。
- **审批点「不允许」只拒本次**：审批卡点击「不允许 / Deny」仅拒绝当前这一次请求，**绝不写入持久 `deny` 规则**波及后续同类请求；持久收回权限统一走「设置 › 权限与放行」手动撤销（仅提供撤销，不设改窄）。
- **公网只读工具免审批**：公开网页抓取、网页搜索与语音转写归类为 `read` 效果，不弹人工审批，但仍严格执行 `C-04` SSRF 边界与联网总开关。
- **不可逆 UI 操作「记住」同站点长期有效**：侧栏浏览器或桌面操控批准不可逆操作并勾选「记住」后，同站点/应用同类操作长期有效（不降级为仅本次）；文件上传仅由显式点名上传的批准覆盖。
- **个人空间跨空间特例**：普通项目空间默认互相隔离；仅个人空间可在空间配置中打开 `space:cross` 并勾选允许使用的项目（`space:use:<partitionId>`），取消勾选即时触发 `onRevoked`（`C-09`）。

## 跨时间服务极薄接线模板（Good vs Bad）

定时任务、后台任务、工作流、同步、MCP 池等任何跨时间或延迟执行服务，统一经 `check / recordGrant / onRevoked`（或 `revocationSignal`）三口接入 `UnifiedPermissionService`，**严禁**私建平行的 `*-authority.ts`、`*-policy.ts`、`*-grants.ts`、权限快照或人工 TTL 倒计时。

**接入示例**

调用方从宿主取得已核实的 `caller`、`subject`、作用域、动作与效果。在派发前以及异步等待后写入前都调用 `check`。仅 `allow` 可继续，`prompt` 交给现有审批口，`deny` 停止。长期操作使用撤权信号，操作结束时中止 `done` 释放订阅。

```ts
import { capability, permissionScopeKey, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";

const scope = { kind: "partition", partitionId } as const;
const action = capability.action(capabilityId);
const subjectKey = subjectKeyOf(subject);
const check = () => permissions.check({ caller, scope, subject, capability: action, effect });
const stopped = permissions.revocationSignal({ scopeKey: permissionScopeKey(scope), subjectKey }, done.signal);
const decision = check();
```

只有本人在审批口明确批准长期授权，才由审批口用本人的受保护上下文写入。仅本次授权传 `lifespan: "once"` 和该次 `call_id`。

```ts
await permissions.recordGrant(humanCaller, { scope, subjectKey, capability: action, origin: "explicit_grant" });
```

**Bad（严禁出现的反模式）**：

```ts
// 反例 1：私建平行授权表或缓存快照并在等待后沿用旧快照
const cachedGrant = { allowed: true, expiresAt: Date.now() + 30 * 60_000 }; // ❌ 禁止 TTL 与私有权限账本

// 反例 2：卸载插件或点击「不允许」时擅自写持久拒绝或清空授权
await permissions.revokeAllForPlugin(pluginUuid); // ❌ 卸载不得清理长期授权
```

## 开发要求

- 负责：全仓唯一的 `UnifiedPermissionService` 实现（`createPermissionService`，持久化于 `home/home.db` 的 `permission_grants` 并带内存索引与撤权通知），以及已提交的本人可信决定记录、项目审批规则、版本与原记录引用（`listGrants` 核验直接本人访问并绑定不透明分页游标）。
- 不负责：业务对象、待审版本与物化结果（归各自动作提供方）；平行权限缓存或自定义 TTL 授权账本。
- 公开入口：`@molis-ai/molis-work-service-permissions`（`src/index.ts`，经 `dist` 导出）；项目审批库表随宿主项目库基线创建，权限表经 `PERMISSIONS_HOME_TABLES` 登记于 `home/home.db`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`、`@molis-ai/molis-work-sync-journal`。
- 不变量：
  - 单一裁决主人与只认本人写（`C-05`）：所有权限判定走 `UnifiedPermissionService.check`，写方法（`recordGrant`、`recordActionGrant`、`patchToggle`、`revoke`、`setDirectoryAccess`、`setProjectTrustTier`）只接受受保护的直接本人调用（`isDirectHuman`），AI、插件、工作流与 MCP 写入一律拒绝；写入事务中途失败整笔回滚并标索引过期，撤权通知仅在提交后派发。
  - 默认长期有效与 `C-09` 即时止写：授权默认长期有效且卸载重装不清理；手动撤销或 `patchToggle(false)` 即时通知 `onRevoked` / `revocationSignal`，阻断后续业务写入；审批点「不允许」只拒单次，不写持久 `deny`。
  - 资产修改、只读工具、站点记住与 A2 边界：`asset:edit:<kind>:<id>` 取代版本锁；网页抓取/搜索/转写按 `read` 免审批（守 `C-04`）；UI 不可逆操作勾选「记住」同站点长期有效（上传仅点名上传批准覆盖）；同分区插件读取外部私密账号 Feed 条目须显式声明 Feed 读取权限，不走 `scope_default`（A2 `U-01`）。
  - 项目可信决定只接受 Host 已核实的项目、动作、安装、入口和操作者，决定记录与业务写入共用项目库事务；同步记录与入口审计字段均不能签发许可；决定的业务结果只按提供方 Manifest 同步集合里的 `approval_outcomes`（`outcomes.ts`）读取摘要并冻结，不跑插件代码。
- 改动后必跑：`node scripts/run-tests.mjs --jobs 1 tests/project-approvals.test.ts tests/permission-matrix.test.ts`
- 相关手册：[docs/system/SECURITY-INVARIANTS.md](../../docs/system/SECURITY-INVARIANTS.md)、[docs/system/CONTRACT-CHANGES.md](../../docs/system/CONTRACT-CHANGES.md)、[可信决定](../../specs/agent-approval/spec.md#36-可信决定)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
