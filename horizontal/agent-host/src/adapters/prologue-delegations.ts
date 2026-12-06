import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { subjectKeyOf, type PermissionGrantRecord, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  DELEGATION_CAPABILITY_PREFIX, WorkDelegationStore, delegationCapability, delegationPermissionSubject, delegationScopeOf, workDelegationKey,
  type WorkDelegationStorage,
} from "../delegations.js";
import { currentDelegation, readDelegationState, type StoredDelegationState } from "../delegation-state.js";
import { agentErrors } from "../errors.js";
import type { PrologueEffects } from "./prologue-effects.js";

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
          // Replacing an existing automatic allow revokes the superseded grant first so `onRevoked` fires immediately (C-09).
          const priorAllow = exact.find(row => row.effect === "allow");
          if (priorAllow) await permissions.revoke(caller, priorAllow.grantId);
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
