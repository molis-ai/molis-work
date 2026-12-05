# 权限 Port 接口草案（上游 Prologue → Work `UnifiedPermissionService`），2026-11-29

依据：上游合同 `docs/slices/slimming-batch-113.md` §1.3 第 1 条、§4.2.1，AGENTS.md §3.5.1。现状基于 main cc8d38c2。

## 现状（要换掉的）
- 记住的批准存在 SDK 进程内存（`RememberedRules.learned`），App 只能轮询 `effects.remembered()` 自己落盘、下次 `createRuntime({ rules })` 再喂回来。
- 没有「记下一条」的通知，也没有撤销通道：`forget(match)` 只删 SDK 内存里的那条，不通知正在跑的执行。

## 装法
`createRuntime({ permissions?: PermissionPort })`。顶层字段，AGENTS §3.7.3 已列 `permissions`。
- 挂了：授权事实只存 App 服务。SDK 不往 `learned` 里记，`remembered()` 返回空数组，`StoredPolicy` 不存记住的规则。
- 没挂：独立嵌入，维持现状（SDK 内存加 App 自己落盘）。
- 两者不并存。

## 接口（TypeScript 草案）

```ts
export interface PermissionPort {
  /** 热路径，同步：只查 App 内存 / 缓存，不做 I/O。不认得就返回 undefined（「没意见」）。 */
  check(request: PermissionCheck): PermissionAnswer | undefined;
  /** 人点了「批准并记住」、或自然意图行为构成授权时，SDK 交给 App 存。SDK 不留副本。 */
  recordGrant(grant: PermissionGrant): void | Promise<void>;
  /** SDK 在 createRuntime 时订阅一次；App 在用户手动撤销时调用 listener。返回退订函数。 */
  onRevoked(listener: (revoked: PermissionRevocation) => void): () => void;
}

/** 稳定键：(scope, subjectId, capability)。不含 TTL / inode / version / 字节级参数。 */
export interface PermissionKey {
  readonly scope: { readonly kind: "user" | "project" | "session"; readonly id: string };
  /** 主体的规范串：工具名 / 授权根内路径段 / 命令 argv 前缀 / 出网目标 / 界面站点（origin 或应用身份）。由 SDK 算好。 */
  readonly subjectId: string;
  /** 能力 = 效应 5 档之一；界面上传 / 收不回动作再带动作名（如 `external_send:upload`）。 */
  readonly capability: string;
}

export interface PermissionCheck {
  readonly key: PermissionKey;
  readonly kind: EffectKind;            // read | local_write | exec | external_send | destructive
  readonly subject: PolicySubject;      // 结构化主体，与 key.subjectId 同源
  readonly escalation?: true;           // 这一笔要逃出沙箱
  readonly grants?: SandboxGrants;      // 这一笔在沙箱内点名多要的
  readonly origin?: { readonly session: string; readonly run: string };
}

export type PermissionAnswer =
  | { readonly outcome: "allow"; readonly via: "persistent_grant" | "action_as_grant"; readonly grantId: string }
  | { readonly outcome: "deny"; readonly why: string; readonly source: "user" | "project" | "org" }
  | { readonly outcome: "ask"; readonly why?: string };

export interface PermissionGrant {
  readonly key: PermissionKey;
  readonly origin: "explicit_grant" | "action_as_grant";
  readonly lifespan: "permanent" | "once";   // 缺省 permanent；once 只给 App 记一笔，不落盘
  readonly match: RuleMatcher;               // 覆盖范围：人点名的，或 SDK 推的最窄那条
  readonly kinds?: readonly EffectKind[];    // 带上这一笔的类别（批「点击」不等于批「发送」）
  readonly escalation?: true;                // 批的是逃出沙箱那一笔
  readonly grants?: SandboxGrants;           // 批的是点名多要的那些
  readonly why: string;
  readonly at: number;
}

export interface PermissionRevocation {
  readonly grantId?: string;                 // 撤一条
  readonly key?: Partial<PermissionKey>;     // 或按键撤一批（比如整个站点、整个工具）
}
```

## 求值顺序（SDK 侧，App 的 `check` 插在第 3 步）
1. 硬底线：硬拒表、Host 路径 / SSRF / 命令注入约束、组织 / 项目地板规则。App 的 allow 盖不过这一步。
2. App `check` 回 `deny`，即显式拒绝 / 手动撤销，直接拒。
3. App `check` 回 `allow`，即持久授权或行为即授权，放行，`via` 原样带进 `PolicyDecision.via`。`DecisionVia` 新增 `"action_as_grant"`。
4. App `check` 回 `ask`，问。
5. App 回 `undefined`：走 SDK 自己的默认档，即同域默认放行 `scope_default` / 审批档 `tier_default` / 往外送和破坏默认问。
6. 不论哪一步得出 ask，`neverPrompt` 照样把它变成拒绝。

**App 存的授权必须守住的覆盖语义**（现在 SDK 的 `approvalCovers` 在守，挂上 Port 后挪到 Work 一侧）：
- `escalation` / `grants`：只有记的时候带着同样或更宽的，才盖得住要逃出沙箱 / 点名多要的那一笔。
- 上传：只有点名了上传的那条才盖得住，整站批准不算。
- `kinds`：批了 `external_send` 不等于批了 `destructive`。

**待 Work 定的一个选择**：上面这套覆盖逻辑放 Work 还是留 SDK？
- 方案 A（上面写的）：Work 的 `check` 自己判覆盖。
- 方案 B：`check` 只按键查出候选授权交回，由 SDK 用现有的 `approvalCovers` 判覆盖。两边语义只有一份实现，Work 侧更薄。
- 我倾向 B，但合同写的是「以 Work §2.4 `check()` 注释为唯一权威」，所以请 Work 合同线拍板。

## 失败怎么说
- `check` 抛错：当作 `ask`。`neverPrompt` 下就是拒绝。绝不当成 allow；记一笔 `permission-check-failed` 诊断，不重试。
- `recordGrant` 失败或 reject：这一笔照样执行，人已经批了。下次没有那条授权就再问一次。记一笔 `permission-record-failed`，不重试、不阻塞。
- Port 没挂：零调用。

## 撤销后零写入怎么保证（底线 C-09）
- SDK 维护一个撤权代数（epoch）。listener 一被调用就同步加一，并清掉 SDK 侧任何对 `check` 结果的缓存。
- 每笔用了 `persistent_grant` / `action_as_grant` 的 Effect，在准备时记下 `grantId` 和当时的代数。
  1. **还没派出的**：派出前的现有复核点（`dispatch` 的 `recheck`）再问一次。被撤的就拒，零执行。
  2. **已在执行的**：命中被撤 `grantId` / 键的那几笔，立刻触发 AbortSignal。走现有取消路径：Host 杀进程组、写入在下一次落盘前停下、迟到结果按已取消隔离，不改写终态。
  3. **跨时间的**：后台命令、队列、停泊等待、子代理续跑在开始时登记它们依赖的 `grantId` / 键，撤销时同样 Abort。不再各自维护授权快照、TTL 或指纹。
- 保证口径：listener 返回之后，再没有新的派出用到被撤的授权；进行中的那一笔被取消。已经交给 OS 的单次原子写可能已完成，那不是「撤后写入」。真不确定外部写有没有发生，才进对账。
- 放宽权限、升级、重启、卸载重装都不触发撤销，零中断。只有用户手动撤销才触发。

## 不在这块做的（另开小 PR）
- 稳定 `rootId` 与 Host 授权根 / 网络 / 沙箱持久化（PA-3）。
- 执行前被拒后同参重试能重新被问（效应链里「失败的未派出 effect」可重新过门）。
- `once` 批准与只活一轮的批准（`remember(rule, { run })`）：建议留在 SDK 内存，随这一跑结束而丢。它们不是长期事实，不算第二本账。请 Work 确认。

## 预计
2 个 PR：① Port 接口、求值接线、`recordGrant`、诊断；② `onRevoked`、撤权代数与 Abort 接到 Effect、后台命令、队列与停泊等待。各自带在旧代码上会失败的撤销零写入测试。

## 统筹初步意见（2026-11-29，待 Work 合同线定稿）
1. 覆盖语义倾向方案 B（只在 SDK 留一份实现）；「候选授权怎么交回」等合同线定。
2. 作用域不由 SDK 定枚举：由 App 在起 Run 时给一个不透明的作用域值（Work 是 home / partition），SDK 原样带回；session 不进持久键。→ `PermissionKey.scope` 改为 `scope: string`（App 给、SDK 不解析）。
3. 「对什么做」不叫 subject（Work 合同里 subject 是「谁在做」）：改名 `target`，并给结构化字段（工具名、MCP serverId、路径段、命令前缀 argv、出网目标 origin、界面站点），拼好的规范串只作辅助键 `targetId`。
4. once 与只活一轮的批准留 SDK 内存；是否另通知 App 一笔供工作记录，等合同线定。
