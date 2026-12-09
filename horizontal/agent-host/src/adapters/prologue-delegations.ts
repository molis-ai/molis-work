import type { HookContext, HookVerdict, Run } from "@prologue/sdk";
import { LOCAL_PERSON_ACTOR_ID, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { permissionScopeKey, subjectKeyOf, type PermissionGrantRecord, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { WorkDelegationPermission } from "../delegation-permissions.js";
import {
  DELEGATION_CAPABILITY_PREFIX, WorkDelegationStore, delegationCapability, delegationPermissionSubject, delegationScopeOf, workDelegationKey,
  type WorkDelegationStorage,
} from "../delegations.js";
import { currentDelegation, readDelegationState, type StoredDelegationState } from "../delegation-state.js";
import { agentErrors } from "../errors.js";
import { AGENT_TOOLS } from "../tool-catalog.js";
import { GATEWAY_TOOLS, MEMORY_TOOLS } from "./prologue-action-gateway.js";
import { SUGGEST_TOOL_PREFIX } from "./prologue-action-tools.js";
import type { PrologueEffects } from "./prologue-effects.js";
import type { PrologueStartInput } from "./prologue-ports.js";
import type { SessionIndex } from "./prologue-session-index.js";
import { stopSdkRun } from "./prologue-stop-run.js";

const WRITING_TOOLS = new Set(AGENT_TOOLS.filter(tool => tool.writes).map(tool => tool.runtime_name ?? tool.name));

const personCaller = (projectId: string | null): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID,
  audience: "user",
  principal: { kind: "human", entry: "workbench" },
  project_id: projectId,
  permissions: [],
});

async function listDelegationGrants(permissions: UnifiedPermissionService, capabilityPrefix: string): Promise<PermissionGrantRecord[]> {
  const found: PermissionGrantRecord[] = [];
  let cursor: string | null = null;
  const reader = personCaller(null);
  do {
    const page = await permissions.listGrants(reader, { capabilityPrefix }, { ...(cursor ? { cursor } : {}), page_size: 200 });
    found.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return found;
}

function exactGrantFor(rows: readonly PermissionGrantRecord[], cap: string): PermissionGrantRecord | undefined {
  const exact = rows.filter(row => row.capability === cap);
  // Explicit deny always takes precedence over allow (fail-closed, C-09).
  return exact.find(row => row.effect === "deny") ?? exact[0];
}

function readStoredFromGrant(grant: PermissionGrantRecord, expectedKey: string): StoredDelegationState {
  const raw = grant.coverage && typeof grant.coverage === "object" && "state" in grant.coverage ? grant.coverage.state : undefined;
  const value = readDelegationState(raw);
  if (workDelegationKey(value.subject) !== expectedKey) throw agentErrors.delegation_unreadable("授权存储版本或主体不一致");
  return value;
}

function isAutomaticGrant(state: StoredDelegationState): boolean {
  const current = currentDelegation(state);
  return state.lifecycle === "open" && current?.mode === "automatic" && current.revoked_at === null && current.scopes.length > 0;
}

/**
 * UnifiedPermissionService-backed storage for work delegations (batch 113 P3b, Decision 70):
 * zero parallel `molis-work-delegation-*` ledger in Prologue NodeStorage; every grant and revocation lives in `permission_grants`,
 * permanent by default, with immediate `onRevoked` / `revocationSignal` notification (`C-09`).
 * When a bare standalone test supplies no `UnifiedPermissionService`, uses an in-memory store with zero parallel disk ledger.
 */
export function createPrologueDelegations(effects: PrologueEffects, permissions?: UnifiedPermissionService): WorkDelegationStore {
  if (!permissions) {
    const records = new Map<string, { version: number; value: unknown }>();
    const memory: WorkDelegationStorage = {
      async read(id) { return structuredClone(records.get(id)?.value); },
      async list() { return [...records.keys()]; },
      async compareAndSet(id, expectedVersion, value, control) {
        await effects.call({ beforeEffect: control.beforeEffect, assert_current: control.assertCurrent }, async () => {
          if ((records.get(id)?.version ?? 0) !== expectedVersion) throw agentErrors.delegation_changed("授权已变化，请按当前范围重新决定");
          records.set(id, { version: expectedVersion + 1, value: structuredClone(value) });
        });
      },
    };
    return new WorkDelegationStore(memory);
  }

  const storage: WorkDelegationStorage = {
    async read(id) {
      const cap = delegationCapability(id);
      const rows = await listDelegationGrants(permissions, cap);
      const grant = exactGrantFor(rows, cap);
      return grant ? readStoredFromGrant(grant, id) : undefined;
    },
    async compareAndSet(id, expectedVersion, value, control) {
      const next = readDelegationState(value);
      if (workDelegationKey(next.subject) !== id) throw agentErrors.delegation_unreadable("授权存储键与主体不一致");
      const cap = delegationCapability(id);
      const scope = delegationScopeOf(next.subject);
      const subjectKey = subjectKeyOf(delegationPermissionSubject(next.subject));
      const caller = personCaller(next.subject.project_id);
      await effects.call({ beforeEffect: control.beforeEffect, assert_current: control.assertCurrent }, async () => {
        const rows = await listDelegationGrants(permissions, cap);
        const exact = rows.filter(row => row.capability === cap);
        const existing = exactGrantFor(exact, cap);
        const currentVersion = existing ? readStoredFromGrant(existing, id).storage_version : 0;
        if (currentVersion !== expectedVersion) throw agentErrors.delegation_changed("授权已变化，请按当前范围重新决定");
        if (isAutomaticGrant(next)) {
          // Single-transaction atomic supersede + insert in `permission-service.ts` (`store()` replaces a changed `delegation:*` allow
          // inside one SQLite tx and emits `onRevoked` strictly after COMMIT, guarding `C-09` & `C-12`).
          await permissions.recordActionGrant(caller, { scope, subjectKey, capability: cap, source: "approval_card", coverage: { state: next } });
        } else {
          // Non-automatic state (`confirm`, `read-only`, `revoked`, `ending`, `ended`, or unset work epoch) stores an explicit deny row;
          // transitioning from `allow` atomically removes the allow and fires `onRevoked` (`C-09`).
          await permissions.recordGrant(caller, {
            scope, subjectKey, capability: cap, effect: "deny", origin: "explicit_grant", source: "approval_card", coverage: { state: next },
          });
        }
      });
    },
    async list() {
      const rows = await listDelegationGrants(permissions, DELEGATION_CAPABILITY_PREFIX);
      return [...new Set(rows.map(row => row.capability.slice(DELEGATION_CAPABILITY_PREFIX.length)))];
    },
  };
  return new WorkDelegationStore(storage, Date.now, permissions);
}

/** Hold the original work selection for one round, with a synchronous invalidation even during start. */
export async function bindWorkDelegation(store: WorkDelegationStore, input: PrologueStartInput, owner: SessionIndex["owner"]) {
  if (!input.delegation) return undefined;
  const subject = assertWorkOwner(input.delegation, input.character.id, owner);
  const startControl = {
    beforeEffect: async () => { await input.beforeStart?.(); requireSynchronous(input.assertBeforeStart?.()); },
    assertCurrent: () => { requireSynchronous(input.assertBeforeStart?.()); },
  };
  await store.ensureWork(subject, startControl);
  const permission = await store.permission(subject);
  startControl.assertCurrent(); permission.assertCurrent();
  return createWorkDelegation(store, permission);
}

function assertWorkOwner(delegation: NonNullable<PrologueStartInput["delegation"]>, roleId: string, owner: SessionIndex["owner"]) {
  const { subject, session_owner_id: sessionOwner } = delegation;
  const { executor } = subject;
  if (subject.kind !== "work" || subject.actor_id !== owner.actor_id || sessionOwner !== owner.project_id
    || subject.project_id !== null && subject.project_id !== sessionOwner
    || executor.plugin_id !== owner.plugin_id || executor.install_id !== owner.install_id || executor.role_id !== roleId) {
    throw agentErrors.delegation_invalid("工作授权与原会话及角色不一致");
  }
  return subject;
}

/** An explicit child continuation takes the current original Work permission; it cannot create or reopen a grant. */
export async function bindExistingWorkDelegation(store: WorkDelegationStore, delegation: PrologueStartInput["delegation"], roleId: string, owner: SessionIndex["owner"]) {
  if (!delegation) return undefined;
  const subject = assertWorkOwner(delegation, roleId, owner);
  const permission = await store.permission(subject);
  permission.assertCurrent();
  return createWorkDelegation(store, permission);
}

function createWorkDelegation(store: WorkDelegationStore, permission: WorkDelegationPermission) {
  const workKey = workDelegationKey(permission.subject);
  const ongoingKey = workDelegationKey({ kind: "ongoing", actor_id: permission.subject.actor_id,
    project_id: permission.subject.project_id, executor: permission.subject.executor });
  // `ended`: the person ended the work (its stop); `withdrawn`: its permission changed or was revoked. Only the first lets a
  // stopped round still record its step's end (S-subtask-stop-record).
  let active: Run | undefined, invalidated = false, ended = false, withdrawn = false;
  const done = new AbortController();
  const assertCurrent = () => {
    if (invalidated) throw agentErrors.delegation_changed("原工作的权限已变化，请按当前范围重新开始");
    permission.assertCurrent();
  };
  const release = store.subscribe(change => {
    const key = workDelegationKey(change.subject);
    if (key !== workKey && key !== ongoingKey) return;
    invalidated = true;
    if (change.reason === "ending") ended = true; else withdrawn = true;
    const original = active;
    return original && change.reason === "selection" ? { settle: () => stopSdkRun(original) } : undefined;
  });
  if (store.permissions) {
    const scopeKey = permissionScopeKey(delegationScopeOf(permission.subject));
    const subjectKey = subjectKeyOf(delegationPermissionSubject(permission.subject));
    const onAbort = () => {
      invalidated = true; withdrawn = true;
      const original = active;
      if (original) void stopSdkRun(original).catch(() => undefined);
    };
    for (const key of [workKey, ongoingKey]) {
      const signal = store.permissions.revocationSignal({ scopeKey, subjectKey, capability: delegationCapability(key) }, done.signal);
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }
  return { store, permission, assertCurrent,
    /** The person ended this work, and nothing withdrew or changed its permission (S-subtask-stop-record). */
    endedByPerson: () => ended && !withdrawn,
    accept(run: Run) { assertCurrent(); active = run; },
    release() { active = undefined; done.abort(); release(); },
  };
}

export type PrologueWorkDelegation = NonNullable<Awaited<ReturnType<typeof bindWorkDelegation>>>;

export function actionWorkVerdict(work: PrologueWorkDelegation | undefined): HookVerdict | undefined {
  if (!work || work.permission.mode === "original") return;
  work.assertCurrent();
  return work.permission.mode === "read-only" ? { kind: "deny", why: "当前工作只允许读取。" } : { kind: "ask", why: "按当前工作权限核对这一笔操作。" };
}

export function workToolVerdict(work: PrologueWorkDelegation | undefined, { toolName, input }: HookContext): HookVerdict | undefined {
  if (!work || work.permission.mode === "original" || !toolName) return;
  work.assertCurrent();
  if (work.permission.mode === "read-only" && (toolName === "board-wait" || toolName === GATEWAY_TOOLS.suggest || toolName === MEMORY_TOOLS.propose || toolName.startsWith(SUGGEST_TOOL_PREFIX))) {
    return { kind: "deny", why: "当前工作只允许读取；可以在回复里提出建议。" };
  }
  if (toolName === GATEWAY_TOOLS.direct) return { kind: "deny", why: `当前工作已选择权限方式，改动使用 ${GATEWAY_TOOLS.change}。` };
  if (toolName === "command-input" || toolName === "start-command" && typeof input === "object" && input !== null && "interactive" in input && input.interactive === true) {
    return { kind: "deny", why: "当前权限方式下使用普通命令或非交互的后台命令。" };
  }
  if (toolName === "surface-act" && typeof input === "object" && input !== null && "do" in input && input.do === "wait") return;
  const writes = toolName === "surface-act" || toolName.startsWith("mcp:") || WRITING_TOOLS.has(toolName);
  if (!writes || toolName === MEMORY_TOOLS.remember && work.permission.mode !== "read-only") return;
  return actionWorkVerdict(work);
}
