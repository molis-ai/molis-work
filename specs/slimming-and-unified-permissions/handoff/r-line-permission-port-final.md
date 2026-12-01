# 权限 Port 定稿（2026-11-29，统筹转 Work 合同线回复；对应 Work 113-3A 设计稿 2.2 节）

取代 `r-line-permission-port-draft.md` 里与本文冲突的部分。Port 里不出现任何 Work 专有名字；对别的 App 通用。

## 装法
- `createRuntime({ permissions?: { port: PermissionPort; identity: PermissionIdentity; deriveIdentity?: (parent: PermissionIdentity, child: { kind: "subagent" | "fork"; session: string }) => PermissionIdentity } })`。
- 每一跑可覆盖：`startAgentRun({ …, identity?: PermissionIdentity })`。
- 子代理 / 分叉：有 `deriveIdentity` 就用它的返回值；没有就原样沿用父级 identity。SDK 绝不自己拼 principal。
- 一笔提案找 identity：按提案 `origin.run` 查装配根私下登记的这一跑 identity；查不到（App 直接准备、不在任何一跑里）就用 Runtime 级 `identity`。`origin` 只用来查表和诊断，不是认人的依据。
- 挂了 Port：长期授权只存 App。SDK 的 `RememberedRules.learned` 不记，`remembered()` 返回 `[]`，`StoredPolicy` 不存记住的规则。没挂：现状不变。两者不并存。

## 接口

```ts
export interface PermissionIdentity {
  /** App 给的不透明作用域，SDK 原样带回。 */
  readonly scope: string;
  /** App 给的不透明「谁在做」，SDK 原样带回。 */
  readonly principal: string;
}

/** 「对什么做」：按种类给结构化字段。 */
export type PermissionTarget =
  | { readonly what: "tool"; readonly name: string }
  | { readonly what: "mcp-tool"; readonly serverId: string; readonly toolName: string }
  | { readonly what: "command"; readonly argv: readonly string[] }        // 可执行文件 + argv 前缀
  | { readonly what: "path"; readonly rootId: string; readonly segments: readonly string[] }
  | { readonly what: "network"; readonly origin: { readonly scheme: string; readonly host: string; readonly port?: number } }
  | { readonly what: "surface"; readonly surface: "browser" | "desktop"; readonly site: string; readonly action?: string }; // site = origin 或应用身份；action 只在上传 / 收不回动作时给

export interface PermissionCheck {
  readonly identity: PermissionIdentity;
  readonly target: PermissionTarget;
  readonly kind: EffectKind;            // read | local_write | exec | external_send | destructive
  readonly escalation?: true;
  readonly grants?: SandboxGrants;
  readonly origin?: { readonly session: string; readonly run: string };   // 只供诊断
}

/** 覆盖范围：内容由 SDK 定，App 原样存、原样交回，不解读。 */
export interface PermissionCoverage {
  readonly match: RuleMatcher;
  readonly kinds?: readonly EffectKind[];
  readonly escalation?: true;
  readonly grants?: SandboxGrants;
}

export interface PermissionCandidate {
  readonly grantId: string;
  readonly via: "persistent_grant" | "action_as_grant";
  readonly coverage: PermissionCoverage;
}

export type PermissionAnswer =
  | { readonly outcome: "candidates"; readonly candidates: readonly PermissionCandidate[] }
  | { readonly outcome: "allow"; readonly via: "action_as_grant" | "scope_default" | "tier_default" }
  | { readonly outcome: "deny"; readonly why?: string; readonly detail?: unknown }
  | { readonly outcome: "ask"; readonly why?: string };

export interface PermissionGrant {
  readonly identity: PermissionIdentity;
  readonly target: PermissionTarget;
  readonly kind: EffectKind;
  readonly origin: "explicit_grant" | "action_as_grant";
  readonly coverage: PermissionCoverage;
  readonly why: string;
  readonly at: number;
}

export interface PermissionRevocation { readonly grantId: string }

export interface PermissionPort {
  /** 同步、只查 App 内存 / 缓存。不认得返回 undefined（没意见）。 */
  check(request: PermissionCheck): PermissionAnswer | undefined;
  /** 只收长期授权（once / 只活一轮的不经 Port）。返回 grantId。 */
  recordGrant(grant: PermissionGrant): { readonly grantId: string } | Promise<{ readonly grantId: string }>;
  /** SDK 在 createRuntime 时订阅一次，返回退订函数。批量撤销由 App 一条条发。 */
  onRevoked(listener: (revoked: PermissionRevocation) => void): () => void;
}
```

`DecisionVia` 对齐为 `action_as_grant | persistent_grant | scope_default | tier_default`。`PolicyDecision` 新增可选 `grantId?`（用了哪条候选）与 `detail?`（App deny 的不透明载荷，原样带回）。

## 求值顺序（`evaluate` 内；App 的回答在各自档位生效）
1. 安全地板：硬拒表、地板拒绝、组织 / 项目拒绝。App 任何回答都盖不过。
2. 显式拒绝：SDK 规则里的拒绝，加 App `deny`（`reason: "rule-deny"`，带 `why`、`detail`）。
3. 已有授权：App `candidates` 逐个转成「人批过的」规则，用 `matches` + `approvalCovers` 判。`floorAsks` 时同样免不掉。第一个盖得住的放行：`via` 取候选的 via，带 `grantId`。一个都盖不住就往下落。
4. 逃出沙箱 / 沙箱内点名多要 → 再问。App 的直接 `allow` 盖不住这两种。
5. 显式询问（SDK 规则或 App `ask`）→ 显式允许（SDK 规则，或 App 直接 `allow`：`via` 原样带）。App 直接 `allow` 盖不住上传，即 `surface` 的 `upload` 动作，落到默认档去问。
6. 默认档：scope_default / tier_default / external_default。
- `neverPrompt` 把任何 ask 变成拒绝。
- App 回 `undefined` 时完全等于现状。

## 记住与只批一次
- 审批回答 `remember` 有值，即「允许（长期有效）」：挂了 Port 时调 `recordGrant`。coverage 用现在 `applyRemember` 算出的那条 match / kinds / escalation / grants；拿到的 `grantId` 记在这笔 Effect 上，供撤销中止用。
- 没给 `remember`，即「仅允许本次」：只放这一笔，不经 Port。
- `remember(rule, { run })` 只活一轮：留 SDK 内存，不经 Port。
- 审批决定事件（现有的那条，由写手找到）带出 `lifespan: "permanent" | "once"`，供 App 进工作记录。
- `recordGrant` 失败或 reject：这一笔照做，记一条 `permission-record-failed` 诊断（审计种类），不重试。
- `check` 抛错：当作 App 回了 `ask`（`neverPrompt` 下即拒绝），记一条 `permission-check-failed`，绝不放行。

## 撤销（PR ②）
- 撤权代数 + 每笔 Effect 记用到的 `grantId`。
  1. 未派出的：派出前复核时拒，零执行。
  2. 在执行的：立刻 Abort，走现有取消路径。
  3. 跨时间的（后台命令、队列、停泊等待、子代理续跑）：开始时登记依赖的 grantId，撤销时同样 Abort。
- 只有 `onRevoked` 触发撤销。放宽、升级、重启、卸载重装都零中断。

## PR 拆分
- ①：接口、装配、identity 登记与派生、`check` 接进 `evaluate`、`recordGrant`、审批事件 lifespan、两条诊断、换包清单。
- ②：`onRevoked`、撤权代数、Abort 接线、跨时间登记。
- 两个 PR 各带在旧代码上会失败的测试。
