# Unified Permission Service and project approval

`@molis-ai/molis-work-service-permissions` is Molis Work's only permission and trusted-decision service layer. On one side it implements the one `UnifiedPermissionService` in the whole repository (`createPermissionService`, persisted in the `permission_grants` table of `home/home.db` and indexed in memory, for synchronous decisions and revocation subscriptions). On the other side it owns the platform's trusted person decision records (`ProjectTrustedDecision`) and the project approval rules.

## The `UnifiedPermissionService` contract and ruling order

The contract is defined in `@molis-ai/molis-work-contracts/platform/permissions`. The Host builds the instance for the runtime environment through `apps/local-host/src/permission-host.ts` (used only inside the Host and not handed to plugins; an isolated entry without a Home uses this package's `memoryPermissionDatabase()`).

### The single ruling order (`check(request)`, synchronous; it may read the database on the first call and after the index is invalidated)

0. **Hard safety floors (`C-02..C-07`, and `C-11` cross-account or cross-space use that was not ticked)** -> refuse.
1. **The person's manual revoke or explicit refusal, a disabled plugin (`C-09`), or a write to a read-only folder** -> refuse. Past that, the person's direct operation (`isDirectHuman`) is allowed (except an unconfirmed irreversible `C-08` operation).
2. **A stored long-lived grant (`permanent`) or action-as-grant (`action_as_grant`)** -> allow.
3. **Same-scope cross-action default allow (`scope_default`)**: inside the same enabled partition, `read` / `local_write` is allowed by default among plugins, tools, Skills and connected MCP.
   - **A2 exception (`U-01`)**: when another plugin in the same partition reads Feed entries of an external private account, **`scope_default` does not apply**, and the Feed read permission must be declared explicitly.
4. **The two-layer folder model and the project trust tier**: a file write looks only at whether the person set the project folder to read-write (`dir:write:<dir_id>`), and a read-only folder always refuses writes (`C-03`). A command inside a folder follows the project trust tier (`trust:workspace-auto` allows, `cautious` asks): efficient until the person chooses, and `cautious` is stored as a deny. Whether AI work in a project may reach the network is the same kind of switch (`trust:agent-network`, on until the person turns it off).
5. **Irreversible external side effects (`external_send` / `destructive`, `C-08`)**: without a step 2 grant (or when an action or category is set to `ask`), this triggers an approval.

### One row per kind of permission

The order above is the same for every permission (`src/permission-evaluate.ts`). What differs between kinds is one row each in `src/permission-rules.ts`: the answer while the person said nothing, why it is refused, whether the Home's row counts too, whether the person's own act is enough, and what else decides it. A new kind of permission is a new row; neither the order nor a caller branches on a permission's name. A name is decided by the longest row it starts with, and a name no row takes is an ordinary action.

### Key semantic rules

- **Long-lived by default, and uninstall does not clear grants**: grants persist across sessions, restarts and upgrades unless revoked. A single-use grant (`once`) ends when used, and an external client can receive a temporary grant for one conversation. **Disabling and uninstalling only revoke the runtime registration and trigger `onRevoked` (`C-09`), and never clear the long-lived grants of `UnifiedPermissionService`**. Reinstalling with the same UUID restores access under those grants. Action, tool and category-default settings store a three-state answer (`allow` / `ask` / `deny`, with priority `deny > ask > allow`; decision 143): turning a switch off writes `deny`, setting an action or category to "Ask every time" writes `ask` (clearing prior `allow` grants on the same action), and only the person changing the setting again (`ui_toggle`) lifts it.
- **Unified edit right for the person's own assets, `asset:edit:<kind>:<id>`**: Skills, Characters, Memory, judgment rules and prompts (`EDITABLE_ASSET_KINDS`) have no version lock at all and a save takes effect at once. Who can edit is always checked by `asset:edit:<kind>:<id>`:
  - By default only the person and subjects the person explicitly authorizes.
  - For assets registered in `ASSET_MANAGE_PERMISSIONS` (`judgment-rule` -> `functions:manage`), an enabled plugin that holds the manage permission can create, edit and disable (`via: "manage_permission"`). Deletion is limited to the person's own UI, and a rule in use is refused a save that would leave it unfinished.
  - For effects registered in `ASSISTANT_ON_REQUEST` (the `destructive` of `memory`, that is, `memory.erase` erasing a sensitive part), when the person speaks directly it is allowed only to the `assistant` subject of the current space (`via: "assistant_on_request"`). Plugins, workflows, MCP and delegated sub-tasks are all refused.
- **Declining an operation** refuses that request only. On the separate personal-space access card, declining access for an external client records a lasting denial until the person enables the client again. Changing a standing permission (to "Ask every time" or "Don't allow") always goes through "Settings › Permissions". Work delegations can also be narrowed there.
- **Read-only public-network tools need no approval**: fetching a public web page, web search and voice transcription are classed with the `read` effect and raise no human approval, but the `C-04` SSRF boundary and the master network switch are still strictly enforced.
- **"Remember" on an irreversible UI operation is long-lived for the same site**: when the side-panel browser or desktop control approves an irreversible operation and "Remember" is ticked, operations of the same kind on the same site or app stay allowed for the long term (not downgraded to this time only). A file upload is covered only by an approval that names the upload explicitly.
- **The personal-space cross-space special case**: ordinary project spaces are isolated from each other by default. Only the personal space may turn on `space:cross` in space settings and tick the projects it may use (`space:use:<partitionId>`). Unticking triggers `onRevoked` at once (`C-09`).

## The very thin wiring template for services that cross time (Good vs Bad)

Any service that runs across time or defers execution (scheduled tasks, background tasks, workflows, sync, the MCP pool) connects to `UnifiedPermissionService` uniformly through the three ports `check / recordGrant / onRevoked` (or `revocationSignal`). It is **forbidden** to build a parallel `*-authority.ts`, `*-policy.ts`, `*-grants.ts`, a permission snapshot or a manual TTL countdown.

**Wiring example**

The caller gets the verified `caller`, `subject`, scope, action and effect from the Host. Call `check` before dispatch and again after an asynchronous wait and before the write. Only `allow` may continue; `prompt` goes to the existing approval port; `deny` stops. A long-running operation uses the revocation signal, and when the operation ends it aborts `done` to release the subscription.

```ts
import { capability, permissionScopeKey, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";

const scope = { kind: "partition", partitionId } as const;
const action = capability.action(capabilityId);
const subjectKey = subjectKeyOf(subject);
const check = () => permissions.check({ caller, scope, subject, capability: action, effect });
const stopped = permissions.revocationSignal({ scopeKey: permissionScopeKey(scope), subjectKey }, done.signal);
const decision = check();
```

Only when the person explicitly approves a long-lived grant at the approval port does the approval port write it, with the person's protected context. A grant for this time only passes `lifespan: "once"` and the `call_id` of that call.

```ts
await permissions.recordGrant(humanCaller, { scope, subjectKey, capability: action, origin: "explicit_grant" });
```

**Bad (anti-patterns that must never appear)**:

```ts
// Bad 1: building a parallel grant table or cached snapshot and reusing the old snapshot after a wait
const cachedGrant = { allowed: true, expiresAt: Date.now() + 30 * 60_000 }; // ❌ TTLs and private permission ledgers are forbidden

// Bad 2: writing a persistent denial or clearing grants on your own when a plugin is uninstalled or "Don't allow" is clicked
await permissions.revokeAllForPlugin(pluginUuid); // ❌ uninstalling must not clear long-lived grants
```

## Development requirements

- Owns: which permissions of an action hand the person's own files or conversations to its caller (`handedOver`), the one `UnifiedPermissionService` implementation in the whole repository (`createPermissionService`, persisted in `permission_grants` of `home/home.db`, with an in-memory index and revocation notices), and the committed trusted person decision records, the project approval rules, versions and references to the original record, and the table a plugin's own library uses up each decision in (`molis_consumed_decisions`, written in the plugin's own transaction) (`listGrants` checks direct person access and binds an opaque paging cursor).
- Does not own: business objects, versions awaiting review and materialized results (they belong to their own action providers); parallel permission caches or custom TTL grant ledgers.
- Public entry: `@molis-ai/molis-work-service-permissions` (`src/index.ts`, exported through `dist`); the project approval tables are created with the Host's project database baseline, and the permission tables are registered in `home/home.db` through `PERMISSIONS_HOME_TABLES`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`, `@molis-ai/molis-work-sync-journal`.
- Invariants:
  - A single ruling owner, and only the person's own writes count (`C-05`): every permission decision goes through `UnifiedPermissionService.check`. The write methods (`recordGrant`, `recordActionGrant`, `setAnswer`, `patchToggle`, `revoke`, `setDirectoryAccess`, `setProjectTrustTier`) accept only a protected direct person call (`isDirectHuman`), and writes by AI, plugins, workflows and MCP are always refused. A write transaction that fails midway rolls back whole and marks the index stale, and revocation notices are dispatched only after the commit.
  - Long-lived by default, and `C-09` stops writes at once: a grant is long-lived by default and is not cleared by uninstall and reinstall. A manual revoke, `setAnswer` tightening (`ask`/`deny`) or `patchToggle(false)` notifies `onRevoked` / `revocationSignal` at once and blocks later business writes. Declining an operation refuses one call. Declining an external client’s request to use personal space records a persistent `deny`.
  - Asset edits, read-only tools, site "Remember" and the A2 boundary: `asset:edit:<kind>:<id>` replaces the version lock. Web fetch, search and transcription are `read` and need no approval (keeping `C-04`). Ticking "Remember" on an irreversible UI operation is long-lived for the same site (an upload is covered only by an approval that names the upload). A plugin in the same partition that reads Feed entries of an external private account must declare the Feed read permission explicitly and does not go through `scope_default` (A2 `U-01`).
  - A project trusted decision accepts only the project, action, install, entry and operator the Host has verified. A project-database write and its decision commit together. In a plugin’s partition library, the business write consumes the decision in its own transaction. The Host then saves the decision record in the project database. Neither a sync record nor an entry audit field can issue a permit. The business result of a decision is read only as a summary, and frozen, from the `approval_outcomes` in the provider Manifest's sync set (`project-decisions.ts`). No plugin code runs.
- Run after a change: `node scripts/run-tests.mjs --jobs 1 tests/project-approvals.test.ts tests/permission-matrix.test.ts`
- Related handbooks: [docs/system/SECURITY-INVARIANTS.md](../../docs/system/SECURITY-INVARIANTS.md), [docs/system/CONTRACT-CHANGES.md](../../docs/system/CONTRACT-CHANGES.md), [Trusted decisions](../../specs/archive/agent-approval/spec.md#36-可信决定); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
