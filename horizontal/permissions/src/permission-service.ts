import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  capability as capabilities, isDirectHuman, isExternalRuntimeClient, permissionScopeKey, permissionSubjectOf, subjectKeyOf,
  type AssetPublishingGrants, type GrantLifespan, type PermissionCaller, type PermissionGrantInput, type PermissionGrantQuery,
  type PermissionCheckRequest, type PermissionDecision,
  type PermissionGrantRecord, type PermissionRevokedEvent, type PermissionScope, type PermissionScopeKey, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey, type PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { finishCursorPage, pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { compareCodeUnits, pageCaller, pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { homeTransaction, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";
import { evaluatePermission, spaceSubjectKey, THIS_COMPUTER_SERVICES, type GrantLookup, type GrantView, type PermissionHost } from "./permission-evaluate.js";
import { PERMISSIONS_HOME_TABLES } from "./permission-schema.js";

/** How the service reaches its library: `work` runs synchronously on the store's held connection and never waits (`withHomeDatabase`). */
export type PermissionDatabase = <T>(work: (db: DatabaseSync) => HomeDatabaseResult<T>) => T;

/** The process warning code a failing `onRevoked` listener is reported with; the revocation itself stands. */
const REVOKE_LISTENER_FAILED = "MOLIS_PERMISSION_REVOKE_LISTENER_FAILED";

export interface PermissionServiceOptions {
  readonly database: PermissionDatabase;
  /** What only the Host knows: whether a subject is enabled here, and the floors that need the file system. */
  readonly host: PermissionHost;
  /**
   * Tells the service its library file may have been replaced (a Home restore releases the Home's connections first); the in-memory
   * index is read again on next use. `check` itself never touches the disk.
   */
  readonly invalidations?: (stale: () => void) => () => void;
  /**
   * Tells the service a call ended (succeeded, failed or cancelled), so the one-time grants bound to it that were not spent are dropped. The
   * action chain says so; a one-time grant never outlives its call.
   */
  readonly callEnded?: (ended: (callId: string) => void) => () => void;
  readonly now?: () => Date;
}

interface Row {
  grant_id: string; scope_key: string; subject_key: string; capability: string; effect: "allow" | "deny";
  origin: "action_as_grant" | "explicit_grant"; source: string | null; subject_label_json: string | null; coverage_json: string | null; created_at: string;
}
type RevokedGrant = Pick<Row, "scope_key" | "subject_key" | "capability" | "grant_id">;
interface Slot { allow?: Row; deny?: Row }
interface OnceGrant { readonly grantId: string; readonly scopeKey: PermissionScopeKey; readonly subjectKey: string; readonly capability: string; readonly callId: string }
interface ConversationGrant { readonly grantId: string; readonly scopeKey: PermissionScopeKey; readonly subjectKey: string; readonly capability: string; readonly conversationId: string; readonly createdAt: string }

const keyOf = (scopeKey: string, subjectKey: string, capability: string) => `${scopeKey}\u0000${subjectKey}\u0000${capability}`;
const isLocalAccess = (capability: string) => capability.startsWith("local:");
/** Capabilities that keep an explicit off decision when their allow is withdrawn. */
const keptOff = (capability: string) => isLocalAccess(capability) || capability.startsWith(capabilities.service(""))
  || capability.startsWith(capabilities.action(""));
/**
 * Capabilities whose stored record carries durable revocation/tombstone state (`S-work-delegations`, `S-77`):
 * direct `revoke()` transitions `allow` in-place to explicit `deny` with revoked metadata and NEVER hard-deletes an existing `deny` tombstone.
 */
const preserveDeny = (capability: string) => capability.startsWith("delegation:") || capability.startsWith("plugin:consent:");

function revokedDelegationCoverage(raw: string | null, at: string): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return undefined; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const state = record.state;
  if (!state || typeof state !== "object" || Array.isArray(state)) return undefined;
  const s = state as Record<string, unknown>;
  if (typeof s.storage_version !== "number" || !Array.isArray(s.selections)) return record;
  return {
    ...record,
    state: {
      ...s,
      submission_id: randomUUID(),
      storage_version: s.storage_version + 1,
      selections: s.selections.map(item =>
        item && typeof item === "object" && !Array.isArray(item) && (item as Record<string, unknown>).revoked_at === null
          ? { ...(item as Record<string, unknown>), revoked_at: at }
          : item,
      ),
    },
  };
}

function revokedConsentCoverage(raw: string | null, at: string): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return undefined; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  return {
    ...record,
    revoked_at: typeof record.revoked_at === "string" ? record.revoked_at : at,
  };
}
const view = (row: Row): GrantView => ({
  grantId: row.grant_id, origin: row.origin,
  ...(row.capability === capabilities.mcpTrustAnnotations && row.coverage_json
    ? { mcpIdentity: JSON.parse(row.coverage_json).identity } : {}),
});
const forbidden = (floor: string, message: string, text_key: string) => new ActionError("actions.forbidden", message, { text_key, details: { floor } });
/** Only the person's own act on this very item lifts an explicit deny; an install's consent, a new task or a copied grant never does. */
const PERSON_SOURCES: ReadonlySet<string> = new Set(["ui_toggle", "approval_card", "os_picker"]);
/** The runtime's own identity holds no lasting grant (C-11): its key is one string for every call it makes. */
const SYSTEM_SUBJECT = subjectKeyOf({ kind: "system" });

/** Every write is the person's decision, reached only through their own protected entries (C-05); anyone else is refused before it stores. */
function requirePerson(caller: PermissionCaller): void {
  if (!isDirectHuman(caller)) throw forbidden("C-05", "Permission changes require the direct user", "workbench.permissions.error.edit-person-only");
}

const text = (value: unknown): string => {
  if (typeof value !== "string") throw new Error("permission_grants row out of shape");
  return value;
};
const textOrNull = (value: unknown): string | null => (value === null ? null : text(value));

/** A stored row read back: the table's CHECK constraints already hold the values, this only gives them their types. */
function rowOf(raw: Record<string, unknown>): Row {
  const effect = text(raw.effect), origin = text(raw.origin);
  if ((effect !== "allow" && effect !== "deny") || (origin !== "action_as_grant" && origin !== "explicit_grant")) {
    throw new Error("permission_grants row out of shape");
  }
  return {
    grant_id: text(raw.grant_id), scope_key: text(raw.scope_key), subject_key: text(raw.subject_key), capability: text(raw.capability), effect, origin,
    source: textOrNull(raw.source), subject_label_json: textOrNull(raw.subject_label_json), coverage_json: textOrNull(raw.coverage_json),
    created_at: text(raw.created_at),
  };
}

function scopeOf(key: string): PermissionScope {
  return key === "home" ? { kind: "home" } : { kind: "partition", partitionId: key.slice("partition:".length) };
}

function record(row: Row): PermissionGrantRecord {
  return {
    lifespan: "permanent", grantId: row.grant_id, scope: scopeOf(row.scope_key), subjectKey: row.subject_key, capability: row.capability, effect: row.effect,
    origin: row.origin, createdAt: row.created_at,
    ...(row.source === null ? {} : { source: row.source as PermissionGrantRecord["source"] & string }),
    ...(row.subject_label_json === null ? {} : { subjectLabel: JSON.parse(row.subject_label_json) }),
    ...(row.coverage_json === null ? {} : { coverage: JSON.parse(row.coverage_json) }),
  };
}

/**
 * The one unified permission service (specs/slimming-and-unified-permissions §2.2–§2.4). Lasting grants live in one table and an
 * in-memory index; `check` never touches the disk. Only the person's revocation (or a narrowing they choose) removes an allow, and it
 * tells `onRevoked` before returning (C-09). Uninstalling, reinstalling, restarting or upgrading removes nothing: there is no call for it.
 */
export interface CopyGrantsOptions {
  /** When provided, only `allow` grants whose capability is in this set are copied (C-11); `deny` grants always carry over. */
  readonly capabilities?: readonly string[];
}

export type PermissionSyncOp =
  | { readonly kind: "toggle"; readonly input: Parameters<UnifiedPermissionService["patchToggle"]>[1] }
  | { readonly kind: "revoke"; readonly grantId: string }
  | { readonly kind: "store"; readonly input: PermissionGrantInput; readonly effect?: "allow" | "deny"; readonly grantId?: string; readonly liftsDeny?: boolean; readonly ifAbsent?: () => boolean };

export type LocalPermissionService = UnifiedPermissionService & {
  copyGrantsFrom(caller: PermissionCaller, fromPluginUuid: PluginUuid, toPluginUuid: PluginUuid, options?: CopyGrantsOptions): Promise<number>;
  /** Synchronous in-memory read of matching stored grants for same-process Host adapters (zero disk hit once loaded). */
  listGrantsSync(query: PermissionGrantQuery): readonly PermissionGrantRecord[];
  /** Synchronous toggle write with immediate error propagation (zero detached promises). */
  patchToggleSync(caller: PermissionCaller, input: Parameters<UnifiedPermissionService["patchToggle"]>[1]): void;
  /** Synchronous revoke write with immediate error propagation (zero detached promises). */
  revokeSync(caller: PermissionCaller, grantId: string): void;
  /** Atomic synchronous batch of toggle/revoke operations in one transaction (rolls back on any error; `onRevoked` fires only after commit). */
  applySync(caller: PermissionCaller, ops: readonly PermissionSyncOp[]): void;
  /** Updates non-authorizing audit metadata (`coverage_json`) on an existing stored allow row; returns false if the grant no longer exists. */
  updateGrantCoverageSync(grantId: string, update: (current: Readonly<Record<string, unknown>> | undefined) => Readonly<Record<string, unknown>>): boolean;
  /** Monotonic revocation counter bumped on every committed revocation (`C-09`), so in-flight calls reject same-value regrants without leaking listeners. */
  revocationEpoch(): number;
  /** Whether `(scopeKey, subjectKey, capability)` saw any committed revocation strictly after `epoch`. */
  revokedSince(epoch: number, scopeKey: PermissionScopeKey, subjectKey: string, capability: string): boolean;
};

export function createPermissionService(options: PermissionServiceOptions): LocalPermissionService {
  const now = options.now ?? (() => new Date());
  const listeners = new Set<Parameters<UnifiedPermissionService["onRevoked"]>[0]>();
  const onceGrants = new Map<string, OnceGrant>();
  /** "This conversation" answers on the personal-space card (S-mcp-personal-binding), by grant id; memory only, gone on restart. */
  const conversationGrants = new Map<string, ConversationGrant>();
  const conversationKey = (key: string, conversationId: string) => `${key}\u0000${conversationId}`;
  const conversationIndex = new Map<string, string>();
  let revocationSeq = 0;
  const lastRevokedAt = new Map<string, number>();
  let index = new Map<string, Slot>(), byId = new Map<string, Row>(), loaded = false;
  options.invalidations?.(() => { loaded = false; onceGrants.clear(); conversationGrants.clear(); conversationIndex.clear(); });
  options.callEnded?.(callId => { for (const [grantId, once] of onceGrants) if (once.callId === callId) onceGrants.delete(grantId); });

  const withDb = <T>(work: (db: DatabaseSync) => HomeDatabaseResult<T>): T => options.database<T>(db => {
    load(db);
    return work(db);
  });
  function load(db: DatabaseSync) {
    if (loaded) return;
    index = new Map();
    byId = new Map();
    for (const raw of db.prepare("SELECT * FROM permission_grants").all()) remember(rowOf(raw));
    loaded = true;
  }
  /** The index as it is; the library is read only on first use and after an invalidation. */
  const current = () => {
    if (!loaded) withDb(() => undefined);
  };
  function remember(row: Row) {
    const key = keyOf(row.scope_key, row.subject_key, row.capability), slot = index.get(key) ?? {};
    slot[row.effect] = row;
    index.set(key, slot);
    byId.set(row.grant_id, row);
  }
  function forget(row: Row) {
    const key = keyOf(row.scope_key, row.subject_key, row.capability), slot = index.get(key);
    if (slot?.[row.effect]?.grant_id === row.grant_id) delete slot[row.effect];
    if (slot && !slot.allow && !slot.deny) index.delete(key);
    byId.delete(row.grant_id);
  }
  /**
   * Tells every listener about every revoked row. The revocation is already committed, so one listener's failure must not keep the others or
   * the later rows from hearing it (an in-flight call's abort may be among them, C-09); each failure is reported once all are told.
   */
  function emit(rows: readonly RevokedGrant[], pending?: Promise<void>[]) {
    if (rows.length > 0) {
      revocationSeq += 1;
      for (const row of rows) lastRevokedAt.set(keyOf(row.scope_key, row.subject_key, row.capability), revocationSeq);
    }
    const listenerFailures: unknown[] = [];
    for (const row of rows) {
      const event: PermissionRevokedEvent = { scopeKey: row.scope_key as PermissionScopeKey, subjectKey: row.subject_key, capability: row.capability, grantId: row.grant_id };
      for (const listener of [...listeners]) {
        try {
          listener(event, pending && (ended => { pending.push(ended); }));
        } catch (error) {
          listenerFailures.push(error);
        }
      }
    }
    for (const error of listenerFailures) {
      process.emitWarning(`a listener of onRevoked failed: ${error instanceof Error ? error.message : String(error)}`,
        { code: REVOKE_LISTENER_FAILED, detail: error instanceof Error ? error.stack : undefined });
    }
  }
  /** The allows the open write takes away; they are told once it commits, never before (a rolled-back revocation revoked nothing). */
  let revoking: RevokedGrant[] | undefined;
  /** Deletes a stored row; an allow going away is a revocation, heard as soon as the write commits. */
  function remove(db: DatabaseSync, row: Row) {
    if (!revoking) throw new Error("permission_grants is changed only inside a write");
    db.prepare("DELETE FROM permission_grants WHERE grant_id = ?").run(row.grant_id);
    forget(row);
    if (row.effect === "allow") revoking.push(row);
  }
  /** Remove session allows only after the durable decision commits; a failed card answer keeps the previous permissions. */
  function stageConversationRevocations(scopeKey: string, subjectKey: string, capability: string) {
    for (const grant of conversationGrants.values()) {
      if (grant.scopeKey === scopeKey && grant.subjectKey === subjectKey && grant.capability === capability
        && !revoking!.some(row => row.grant_id === grant.grantId)) {
        revoking!.push({ scope_key: scopeKey, subject_key: subjectKey, capability, grant_id: grant.grantId });
      }
    }
  }
  /** Takes one conversation answer away by its id; the caller tells the revocation. */
  function forgetConversation(grantId: string): ConversationGrant | undefined {
    const grant = conversationGrants.get(grantId);
    if (!grant) return undefined;
    conversationGrants.delete(grantId);
    conversationIndex.delete(conversationKey(keyOf(grant.scopeKey, grant.subjectKey, grant.capability), grant.conversationId));
    return grant;
  }
  function store(db: DatabaseSync, input: PermissionGrantInput, effect: "allow" | "deny", liftsDeny = PERSON_SOURCES.has(input.source ?? ""), explicitGrantId?: string): Row {
    if (effect === "allow" && input.subjectKey === SYSTEM_SUBJECT) throw forbidden("C-11", "System subject cannot hold a persistent grant", "workbench.permissions.error.once-only");
    const scopeKey = permissionScopeKey(input.scope), slot = index.get(keyOf(scopeKey, input.subjectKey, input.capability));
    // A lasting deny ends every conversation answer on the same key: the person's "no" outranks what they allowed for one conversation.
    if (effect === "deny") stageConversationRevocations(scopeKey, input.subjectKey, input.capability);
    const opposite = slot?.[effect === "allow" ? "deny" : "allow"];
    // Remove opposite before inserting so an allow→deny transition that preserves the same grant_id (e.g. consent revoke) has no PK collision;
    // `onRevoked` still fires only after COMMIT.
    if (opposite && (effect === "deny" || liftsDeny)) remove(db, opposite);
    let row = index.get(keyOf(scopeKey, input.subjectKey, input.capability))?.[effect];
    if (row && effect === "allow" && (row.capability.startsWith("delegation:") || row.capability === capabilities.mcpTrustAnnotations) && input.coverage !== undefined) {
      const nextCoverage = JSON.stringify(input.coverage);
      if (row.coverage_json !== nextCoverage) {
        // Supersede an active allow atomically inside this transaction so `onRevoked` fires after COMMIT (`C-09`, `C-12`).
        remove(db, row);
        row = undefined;
      }
    }
    if (!row) {
      row = {
        grant_id: explicitGrantId ?? randomUUID(), scope_key: scopeKey, subject_key: input.subjectKey, capability: input.capability, effect, origin: input.origin,
        source: input.source ?? null, subject_label_json: input.subjectLabel === undefined ? null : JSON.stringify(input.subjectLabel),
        coverage_json: input.coverage === undefined ? null : JSON.stringify(input.coverage), created_at: now().toISOString(),
      };
      db.prepare(`INSERT INTO permission_grants (grant_id, scope_key, subject_key, capability, effect, origin, source, subject_label_json, coverage_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.grant_id, row.scope_key, row.subject_key, row.capability, row.effect, row.origin, row.source,
        row.subject_label_json, row.coverage_json, row.created_at);
      remember(row);
      // A newly recorded explicit deny revokes whatever relied on default, inherited, once, or conversation access (C-09).
      if (effect === "deny" && !opposite) revoking!.push(row);
    } else if (input.coverage !== undefined) {
      const nextCoverage = JSON.stringify(input.coverage);
      if (row.coverage_json !== nextCoverage) {
        db.prepare("UPDATE permission_grants SET coverage_json = ? WHERE grant_id = ?").run(nextCoverage, row.grant_id);
        row = { ...row, coverage_json: nextCoverage };
        remember(row);
      }
    }
    return row;
  }
  /**
   * One transaction on the library. The index changes as rows are written, so a write that fails (and rolls back) leaves it read again from
   * the library on next use: an allow it added is never seen, a row it removed comes back. Revocations are told only after the commit.
   */
  const write = <T>(work: (db: DatabaseSync) => HomeDatabaseResult<T>, pending?: Promise<void>[]): T => {
    const revoked: RevokedGrant[] = [];
    revoking = revoked;
    let result: T;
    try {
      // A transaction's result is its work's, which the type already holds to anything but a promise (as `withHomeTransaction` does).
      result = withDb<T>(db => homeTransaction<T>(db, () => work(db), PERMISSIONS_HOME_TABLES.owner) as HomeDatabaseResult<T>);
    } catch (error) {
      loaded = false;
      throw error;
    } finally {
      revoking = undefined;
    }
    for (const row of revoked) {
      onceGrants.delete(row.grant_id);
      forgetConversation(row.grant_id);
    }
    emit(revoked, pending);
    return result;
  };

  /** The transaction and revocation dispatch stay synchronous. The caller receives confirmation after its workers exit. */
  async function confirmWithdrawal<T>(change: (pending: Promise<void>[]) => T): Promise<T> {
    const pending: Promise<void>[] = [];
    const result = change(pending);
    await Promise.all(pending);
    return result;
  }

  const lookup: GrantLookup = {
    find: (scopeKey, subjectKey, capability) => {
      const slot = index.get(keyOf(scopeKey, subjectKey, capability));
      return { ...(slot?.allow ? { allow: view(slot.allow) } : {}), ...(slot?.deny ? { deny: view(slot.deny) } : {}) };
    },
    spendOnce: (grantId, key) => {
      const once = onceGrants.get(grantId);
      if (!once || once.scopeKey !== key.scopeKey || once.subjectKey !== key.subjectKey || once.capability !== key.capability) return undefined;
      if (once.callId !== key.callId) return undefined;
      onceGrants.delete(grantId);
      return { grantId, origin: "explicit_grant" };
    },
    conversation: (scopeKey, subjectKey, capability, conversationId) => {
      const grantId = conversationIndex.get(conversationKey(keyOf(scopeKey, subjectKey, capability), conversationId));
      return grantId ? { grantId, origin: "explicit_grant" } : undefined;
    },
  };

  async function recordGrant(caller: PermissionCaller, input: PermissionGrantInput, assertBeforeStore?: (current: PermissionGrantRecord | undefined) => void): Promise<{ readonly grantId: string; readonly lifespan: GrantLifespan }> {
    requirePerson(caller);
    const lifespan: GrantLifespan = input.lifespan ?? "permanent", effect = input.effect ?? "allow";
    const check = (db: DatabaseSync) => {
      if (!assertBeforeStore) return;
      const scopeKey = permissionScopeKey(input.scope);
      const rows = db.prepare("SELECT * FROM permission_grants WHERE scope_key = ? AND subject_key = ? AND capability = ?")
        .all(scopeKey, input.subjectKey, input.capability).map(rowOf);
      // A conditional store must compare and replace the rows in this transaction, including a denial written by another owner.
      const cached = index.get(keyOf(scopeKey, input.subjectKey, input.capability));
      if (cached?.allow) forget(cached.allow);
      if (cached?.deny) forget(cached.deny);
      for (const row of rows) remember(row);
      const current = rows.find(row => row.effect === "deny") ?? rows[0];
      requireSynchronous(assertBeforeStore(current && record(current)));
    };
    if (input.lifespan === "once") {
      if (effect === "deny") throw new ActionError("actions.input_invalid", "One-time grants cannot deny access", { text_key: "workbench.permissions.error.persistent-denial" });
      // The type asks for the call, but the input is built at run time: a one-time grant no call is bound to could never be spent or dropped.
      if (typeof input.call_id !== "string" || input.call_id === "") throw new ActionError("actions.input_invalid", "One-time grant requires a call ID", { text_key: "common.error.invalid" });
      const grantId = randomUUID();
      if (assertBeforeStore) withDb(check);
      onceGrants.set(grantId, { grantId, scopeKey: permissionScopeKey(input.scope), subjectKey: input.subjectKey, capability: input.capability, callId: input.call_id });
      return { grantId, lifespan };
    }
    if (input.lifespan === "conversation") {
      // Only the personal-space card's answer for an outside client's switch (S-mcp-personal-binding) lasts a conversation; a "no" is lasting.
      if (effect === "deny") throw new ActionError("actions.input_invalid", "Conversation grants cannot deny access", { text_key: "workbench.permissions.error.persistent-denial" });
      if (input.capability !== capabilities.clientUse || !input.subjectKey.startsWith("mcp_client:") || !isExternalRuntimeClient(input.subjectKey.slice("mcp_client:".length))
        || input.scope.kind !== "partition" || input.scope.partitionId !== PERSONAL_SPACE_PROJECT_ID) {
        throw new ActionError("actions.input_invalid", "Conversation grants require an external tool in personal space", { text_key: "workbench.permissions.error.conversation-tools-only" });
      }
      if (typeof input.conversation_id !== "string" || input.conversation_id === "") throw new ActionError("actions.input_invalid", "Conversation grant requires a conversation ID", { text_key: "common.error.invalid" });
      const scopeKey = permissionScopeKey(input.scope), key = conversationKey(keyOf(scopeKey, input.subjectKey, input.capability), input.conversation_id);
      const existing = conversationIndex.get(key);
      if (existing) return { grantId: existing, lifespan };
      const grantId = randomUUID();
      conversationGrants.set(grantId, { grantId, scopeKey, subjectKey: input.subjectKey, capability: input.capability, conversationId: input.conversation_id, createdAt: now().toISOString() });
      conversationIndex.set(key, grantId);
      return { grantId, lifespan };
    }
    const row = await confirmWithdrawal(pending => write(db => { check(db); return store(db, input, effect); }, pending));
    return { grantId: row.grant_id, lifespan };
  }

  function setSpaceGrant(partitionId: string, capability: string, effect: "allow" | "deny" | undefined, pending?: Promise<void>[]) {
    const scope: PermissionScope = { kind: "partition", partitionId }, subjectKey = spaceSubjectKey(partitionId);
    write(db => {
      if (effect) {
        store(db, { scope, subjectKey, capability, origin: "action_as_grant", source: "ui_toggle" }, effect);
        return;
      }
      const slot = index.get(keyOf(permissionScopeKey(scope), subjectKey, capability));
      if (slot?.allow) remove(db, slot.allow);
    }, pending);
  }

  function applyToggleInTx(db: DatabaseSync, input: Parameters<UnifiedPermissionService["patchToggle"]>[1]): void {
    if (input.enabled) {
      store(db, { scope: input.scope, subjectKey: input.subjectKey, capability: input.capability, origin: "action_as_grant", source: "ui_toggle" }, "allow");
      return;
    }
    const slot = index.get(keyOf(permissionScopeKey(input.scope), input.subjectKey, input.capability));
    // Turning a switch off ends the conversation answers on it as well (S-mcp-personal-binding).
    stageConversationRevocations(permissionScopeKey(input.scope), input.subjectKey, input.capability);
    // Turning local file or network access, or a held platform service (batch 113 P3), off is kept as an explicit deny, so a reinstall,
    // re-enable or re-add never turns it back on by itself. So is one action the person turned off (batch 113 P3, U8): only that item is
    // refused, every other action in the space still passes on the space default, and only the person turning it back on lifts it.
    if (keptOff(input.capability) || input.capability.startsWith("assistant:")
      || input.capability === capabilities.operateBrowser || input.capability === capabilities.operateComputer) {
      // `store()` stages revocation for every newly recorded explicit deny (C-09), including ones that took no stored allow away.
      store(db, { scope: input.scope, subjectKey: input.subjectKey, capability: input.capability, origin: "explicit_grant", source: "ui_toggle" }, "deny");
    } else if (slot?.allow) remove(db, slot.allow);
  }

  function applyRevokeInTx(db: DatabaseSync, grantId: string): void {
    const row = byId.get(grantId);
    if (!row) return;
    if (preserveDeny(row.capability)) {
      // Never delete delegation tombstones (`ended`/`confirm`/`read-only`) or revoked consent records (`S-work-delegations`, `S-77`).
      if (row.effect === "deny") return;
      const at = now().toISOString();
      const coverage = row.capability.startsWith("delegation:")
        ? revokedDelegationCoverage(row.coverage_json, at)
        : revokedConsentCoverage(row.coverage_json, at);
      store(db, {
        scope: scopeOf(row.scope_key),
        subjectKey: row.subject_key,
        capability: row.capability,
        origin: "explicit_grant",
        source: "ui_toggle",
        ...(coverage === undefined ? {} : { coverage }),
      }, "deny", true, row.capability.startsWith("plugin:consent:") ? row.grant_id : undefined);
      return;
    }
    if (row.effect === "allow" && keptOff(row.capability)) {
      applyToggleInTx(db, { scope: scopeOf(row.scope_key), subjectKey: row.subject_key, capability: row.capability, enabled: false });
    } else remove(db, row);
  }

  function patchToggleSync(caller: PermissionCaller, input: Parameters<UnifiedPermissionService["patchToggle"]>[1], pending?: Promise<void>[]): void {
    requirePerson(caller);
    write(db => { applyToggleInTx(db, input); }, pending);
  }

  function revokeSync(caller: PermissionCaller, grantId: string, pending?: Promise<void>[]): void {
    requirePerson(caller);
    const once = onceGrants.get(grantId) ?? forgetConversation(grantId);
    if (once) {
      onceGrants.delete(grantId);
      emit([{ scope_key: once.scopeKey, subject_key: once.subjectKey, capability: once.capability, grant_id: grantId }], pending);
      return;
    }
    write(db => { applyRevokeInTx(db, grantId); }, pending);
  }

  function applySync(caller: PermissionCaller, ops: readonly PermissionSyncOp[]): void {
    requirePerson(caller);
    if (ops.length === 0) return;
    const decided = (db: DatabaseSync, { scope, subjectKey, capability }: PermissionGrantInput) =>
      db.prepare("SELECT 1 FROM permission_grants WHERE scope_key = ? AND subject_key = ? AND capability = ?")
        .get(permissionScopeKey(scope), subjectKey, capability);
    // A start can find all its decisions already recorded by the partition. Only a write needs a transaction.
    if (ops.every(op => op.kind === "store" && op.ifAbsent) &&
      withDb(db => ops.every(op => op.kind === "store" && decided(db, op.input)))) return;
    const transient = new Map<string, RevokedGrant>();
    const dbOps: PermissionSyncOp[] = [];
    for (const op of ops) {
      if (op.kind === "revoke" && (onceGrants.has(op.grantId) || conversationGrants.has(op.grantId))) {
        const once = onceGrants.get(op.grantId) ?? conversationGrants.get(op.grantId)!;
        transient.set(op.grantId, { scope_key: once.scopeKey, subject_key: once.subjectKey, capability: once.capability, grant_id: op.grantId });
      } else {
        dbOps.push(op);
      }
    }
    if (dbOps.length > 0) {
      write(db => {
        // Retire in-memory decisions together with the durable ones, only once the transaction commits.
        revoking!.push(...transient.values());
        for (const op of dbOps) {
          if (op.kind === "toggle") applyToggleInTx(db, op.input);
          else if (op.kind === "store") {
            // C-09: an install or enable preserves either decision, including one just committed by another Home writer.
            if (op.ifAbsent && (decided(db, op.input) || op.ifAbsent() !== true)) continue;
            store(db, op.input, op.effect ?? op.input.effect ?? "allow", op.liftsDeny, op.grantId);
          } else applyRevokeInTx(db, op.grantId);
        }
      });
    }
    else if (transient.size) {
      for (const id of transient.keys()) {
        onceGrants.delete(id);
        forgetConversation(id);
      }
      emit([...transient.values()]);
    }
  }

  function updateGrantCoverageSync(
    grantId: string,
    update: (current: Readonly<Record<string, unknown>> | undefined) => Readonly<Record<string, unknown>>,
  ): boolean {
    return write(db => {
      const row = byId.get(grantId);
      // D-22. Server identity is authorizing data, never editable by the audit-metadata path.
      if (!row || row.effect !== "allow" || row.capability === capabilities.mcpTrustAnnotations) return false;
      const currentCoverage = row.coverage_json === null ? undefined : JSON.parse(row.coverage_json) as Readonly<Record<string, unknown>>;
      const nextCoverage = JSON.stringify(update(currentCoverage));
      if (row.coverage_json !== nextCoverage) {
        db.prepare("UPDATE permission_grants SET coverage_json = ? WHERE grant_id = ?").run(nextCoverage, row.grant_id);
        remember({ ...row, coverage_json: nextCoverage });
      }
      return true;
    });
  }

  const check = (request: PermissionCheckRequest): PermissionDecision => {
    current();
    return evaluatePermission(request, options.host, lookup);
  };
  /** Asked inside the write, so a withdrawal recorded meanwhile is never followed by a fresh allow. */
  const requireRecorded = (partitionId: string, assetUuid: string, state: "published" | "withdrawn") => {
    if (partitionId === PERSONAL_SPACE_PROJECT_ID || options.host.publishing?.(partitionId, assetUuid) !== state) {
      throw state === "published"
        ? forbidden("C-11", "Missing personal publication record", "workbench.permissions.error.publication-missing")
        : forbidden("C-11", "Missing personal withdrawal record", "workbench.permissions.error.withdrawal-missing");
    }
  };
  const assetPublishing: AssetPublishingGrants = {
    mayPublish: (caller, partitionId) => partitionId !== PERSONAL_SPACE_PROJECT_ID && check({
      scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subject: permissionSubjectOf(caller.principal), caller,
      capability: capabilities.spacePush(partitionId), effect: "local_write" }).verdict === "allow",
    readable: (partitionId, assetUuid) => {
      current();
      const held = lookup.find(permissionScopeKey({ kind: "partition", partitionId }), spaceSubjectKey(partitionId), capabilities.assetRead(assetUuid));
      return Boolean(held.allow && !held.deny) && options.host.publishing?.(partitionId, assetUuid) === "published";
    },
    allow: (partitionId, assetUuid, caller) => {
      if (caller && !assetPublishing.mayPublish(caller, partitionId)) throw forbidden("C-11", "Publishing to project denied", "workbench.permissions.error.publish-denied");
      write(db => {
        requireRecorded(partitionId, assetUuid, "published");
        // Only the person's own publishing lifts a refusal they set for this version there.
        store(db, { scope: { kind: "partition", partitionId }, subjectKey: spaceSubjectKey(partitionId), capability: capabilities.assetRead(assetUuid),
          origin: "action_as_grant", source: "ui_toggle" }, "allow", caller !== undefined && isDirectHuman(caller));
      });
    },
    withdraw: async (partitionId, assetUuid, caller) => {
      if (caller) requirePerson(caller);
      await confirmWithdrawal(pending => write(db => {
        requireRecorded(partitionId, assetUuid, "withdrawn");
        const allow = index.get(keyOf(permissionScopeKey({ kind: "partition", partitionId }), spaceSubjectKey(partitionId), capabilities.assetRead(assetUuid)))?.allow;
        if (allow) remove(db, allow);
      }, pending));
    },
  };
  const service: LocalPermissionService = {
    check,
    assetPublishing,
    holdsService: ({ plugin_uuid, space, permission, effect, use }) => {
      const principal = { kind: "plugin", plugin_uuid } as const, capability = capabilities.service(permission);
      const asked = use === "read" && effect === "external_send" && !THIS_COMPUTER_SERVICES.includes(permission) ? "read" : effect;
      const ask = (scope: PermissionScope) => check({ scope, subject: { kind: "plugin", pluginUuid: plugin_uuid }, caller: { principal, project_id: space }, capability, effect: asked });
      const decision = ask(space ? { kind: "partition", partitionId: space } : { kind: "home" });
      if (decision.verdict === "allow" || space === null) return decision.verdict === "allow";
      if (decision.verdict === "deny" && (decision.reasonKey === "permissions.deny.explicit" || decision.floorId === "C-09")) return false;
      return ask({ kind: "home" }).verdict === "allow";
    },
    recordGrant,
    recordActionGrant: async (caller, input) => {
      requirePerson(caller);
      const row = write(db => store(db, { ...input, origin: "action_as_grant" }, "allow"));
      return { grantId: row.grant_id };
    },
    copyGrantsFrom: async (caller, from: PluginUuid, to: PluginUuid, copyOptions?: CopyGrantsOptions) => {
      requirePerson(caller);
      const allowed = copyOptions?.capabilities ? new Set(copyOptions.capabilities) : undefined;
      return confirmWithdrawal(pending => write(db => {
        // A copied allow never lifts a deny the successor already carries.
        // Predecessor-read grants belong only to the specific pair that agreed to them (C-10) and never transfer.
        // When `copyOptions.capabilities` is given, only `allow` rows declared by the successor are copied (C-11); `deny` rows still carry over.
        const source = pluginSubjectKey(from), target = pluginSubjectKey(to);
        const sourceRows = [...byId.values()].filter(row => row.subject_key === source);
        // Copy `deny` rows before `allow` rows so a source deny always blocks a same-key allow, and never store a stray `allow` beside an existing `deny` (C-09).
        const ordered = [...sourceRows.filter(row => row.effect === "deny"), ...sourceRows.filter(row => row.effect === "allow")];
        let copied = 0;
        for (const row of ordered) {
          if (row.capability.startsWith("plugin:read-predecessor:") || row.capability.startsWith("plugin:consent:") || row.capability.startsWith("plugin:dir:") || row.capability.startsWith("delegation:")) continue;
          if (row.effect === "allow" && allowed && !allowed.has(row.capability)) continue;
          const slot = index.get(keyOf(row.scope_key, target, row.capability));
          if (row.effect === "allow" && slot?.deny) continue;
          const before = slot?.[row.effect];
          store(db, { scope: scopeOf(row.scope_key), subjectKey: target, capability: row.capability, origin: row.origin, effect: row.effect,
            ...(row.source === null ? {} : { source: row.source as PermissionGrantRecord["source"] & string }),
            ...(row.subject_label_json === null ? {} : { subjectLabel: JSON.parse(row.subject_label_json) }),
            ...(row.coverage_json === null ? {} : { coverage: JSON.parse(row.coverage_json) }) }, row.effect, false);
          if (!before) copied += 1;
        }
        return copied;
      }, pending));
    },
    setDirectoryAccess: async (caller, partitionId, dirId, mode) => {
      requirePerson(caller);
      await confirmWithdrawal(pending => setSpaceGrant(partitionId, capabilities.dirWrite(dirId), mode === "read-write" ? "allow" : "deny", pending));
    },
    directoryAccess: (partitionId, dirId) => {
      current();
      const slot = lookup.find(permissionScopeKey({ kind: "partition", partitionId }), spaceSubjectKey(partitionId), capabilities.dirWrite(dirId));
      return slot.deny ? "read-only" : slot.allow ? "read-write" : undefined;
    },
    setProjectTrustTier: async (caller, partitionId, tier) => {
      requirePerson(caller);
      await confirmWithdrawal(pending => setSpaceGrant(partitionId, capabilities.workspaceAuto, tier === "workspace-auto" ? "allow" : undefined, pending));
    },
    patchToggleSync,
    revokeSync,
    applySync,
    updateGrantCoverageSync,
    revocationEpoch: () => revocationSeq,
    revokedSince: (epoch, scopeKey, subjectKey, capability) => (lastRevokedAt.get(keyOf(scopeKey, subjectKey, capability)) ?? 0) > epoch,
    patchToggle: (caller, input) => confirmWithdrawal(pending => patchToggleSync(caller, input, pending)),
    revoke: (caller, grantId) => confirmWithdrawal(pending => revokeSync(caller, grantId, pending)),
    onRevoked: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    revocationSignal: (filter, done) => {
      const controller = new AbortController();
      const stop = service.onRevoked(event => {
        if ((filter.scopeKey === undefined || filter.scopeKey === event.scopeKey) && (filter.subjectKey === undefined || filter.subjectKey === event.subjectKey)
          && (filter.capability === undefined || filter.capability === event.capability) && (filter.grantId === undefined || filter.grantId === event.grantId)) {
          stop();
          controller.abort(event);
        }
      });
      done?.addEventListener("abort", stop, { once: true });
      return controller.signal;
    },
    listGrantsSync: (query: PermissionGrantQuery): readonly PermissionGrantRecord[] => {
      current();
      const rows: PermissionGrantRecord[] = [];
      for (const row of byId.values()) {
        if (query.scopeKey !== undefined && row.scope_key !== query.scopeKey) continue;
        if (query.subjectKey !== undefined && row.subject_key !== query.subjectKey) continue;
        if (query.capabilityPrefix !== undefined && !row.capability.startsWith(query.capabilityPrefix)) continue;
        if (query.effect !== undefined && row.effect !== query.effect) continue;
        rows.push(record(row));
      }
      return rows;
    },
    listGrants: async (caller: ActionCallContext, query: PermissionGrantQuery, page?: PageRequest): Promise<Page<PermissionGrantRecord>> => withDb(db => {
      if (!isDirectHuman(caller)) throw forbidden("C-11", "Permission listing requires the direct user", "workbench.permissions.error.read-person-only");
      const where: string[] = [], values: string[] = [];
      const filter = (clause: string, ...bound: string[]) => {
        where.push(clause);
        values.push(...bound);
      };
      if (query.scopeKey !== undefined) filter("scope_key = ?", query.scopeKey);
      if (query.subjectKey !== undefined) filter("subject_key = ?", query.subjectKey);
      if (query.capabilityPrefix !== undefined) filter("substr(capability, 1, length(?)) = ?", query.capabilityPrefix, query.capabilityPrefix);
      if (query.effect !== undefined) filter("effect = ?", query.effect);
      const size = pageSize(page?.page_size, Number.MAX_SAFE_INTEGER);
      const cursor = pageCursor(["text", "text"], pageCaller(caller), ["permission-grants", ...where, ...values]);
      const after = cursor.decode(page?.cursor);
      if (after) filter("(created_at, grant_id) > (?, ?)", ...after);
      const rows = db.prepare(`SELECT * FROM permission_grants WHERE ${where.join(" AND ") || "1"} ORDER BY created_at, grant_id LIMIT ?`)
        .all(...values, BigInt(size) + 1n).map(raw => record(rowOf(raw)));
      // Both sources share the creation-time/id cursor. Fetch at most one page from the lasting table even with active sessions.
      for (const grant of conversationGrants.values()) {
        if ((query.scopeKey !== undefined && query.scopeKey !== grant.scopeKey) || (query.subjectKey !== undefined && query.subjectKey !== grant.subjectKey)
          || (query.capabilityPrefix !== undefined && !grant.capability.startsWith(query.capabilityPrefix)) || query.effect === "deny") continue;
        if (after && (grant.createdAt < after[0] || (grant.createdAt === after[0] && grant.grantId <= after[1]))) continue;
        rows.push({ lifespan: "conversation", conversationId: grant.conversationId, grantId: grant.grantId, createdAt: grant.createdAt,
          scope: scopeOf(grant.scopeKey), subjectKey: grant.subjectKey, capability: grant.capability, origin: "explicit_grant", effect: "allow", source: "approval_card" });
      }
      if (conversationGrants.size) rows.sort((a, b) => compareCodeUnits(a.createdAt, b.createdAt) || compareCodeUnits(a.grantId, b.grantId));
      return finishCursorPage(rows, size, row => cursor.encode(row.createdAt, row.grantId));
    }),
  };
  return service;
}
