import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ActionError, errorMessage, PERSONAL_SPACE_PROJECT_ID, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  actionReferenceOfGrant, ALL_AGENTS_SUBJECT_KEY, ALL_MCP_CLIENTS_SUBJECT_KEY, capability as capabilities, isDirectHuman, isExternalRuntimeClient, permissionScopeKey, permissionSubjectOf, subjectKeyOf,
  type AssetPublishingGrants, type GrantLifespan, type PermissionAnswer, type PermissionCaller, type PermissionGrantInput, type PermissionGrantQuery,
  type PermissionCheckRequest, type PermissionDecision, type PermissionGrantRecord, type PermissionRevokedEvent,
  type PermissionScope, type PermissionScopeKey, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey, type PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { finishCursorPage, pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { compareCodeUnits, isRecord, pageCaller, pageCursor, parseJson } from "@molis-ai/molis-work-plugin-sdk";
import { homeTransaction, type HomeDatabaseResult, type HomeTables } from "@molis-ai/molis-work-storage";
import { evaluatePermission, type PermissionHost } from "./permission-evaluate.js";
import { ruleOf, spaceSubjectKey, THIS_COMPUTER_SERVICES, type GrantLookup, type GrantView } from "./permission-rules.js";

/**
 * The permission service's tables in `home.db` (113-4 ②): one table of lasting grants, keyed by (scope, subject key, capability) and nothing
 * else (specs/slimming-and-unified-permissions §2.4): no expiry, install number, digest, inode or version column. An allow and an explicit
 * deny may sit on the same key; the deny wins, then "ask every time" (decision 143).
 */
export const PERMISSIONS_HOME_TABLES: HomeTables = { block: "home", owner: "horizontal/permissions", schema: `
CREATE TABLE IF NOT EXISTS permission_grants (
  grant_id TEXT PRIMARY KEY,
  scope_key TEXT NOT NULL,
  subject_key TEXT NOT NULL,
  capability TEXT NOT NULL,
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'ask', 'deny')),
  origin TEXT NOT NULL CHECK (origin IN ('action_as_grant', 'explicit_grant')),
  source TEXT CHECK (source IS NULL OR source IN ('os_picker', 'ui_toggle', 'install_consent', 'approval_card', 'task_created')),
  subject_label_json TEXT CHECK (subject_label_json IS NULL OR json_valid(subject_label_json)),
  coverage_json TEXT CHECK (coverage_json IS NULL OR json_valid(coverage_json)),
  created_at TEXT NOT NULL,
  UNIQUE(scope_key, subject_key, capability, effect)
);
CREATE INDEX IF NOT EXISTS permission_grants_listing ON permission_grants(created_at, grant_id);
CREATE INDEX IF NOT EXISTS permission_grants_subject ON permission_grants(subject_key, scope_key);
` };

/** How the service reaches its library: `work` runs synchronously on the store's held connection and never waits (`withHomeDatabase`). */
export type PermissionDatabase = <T>(work: (db: DatabaseSync) => HomeDatabaseResult<T>) => T;

export interface PermissionServiceOptions {
  readonly database: PermissionDatabase;
  /** What only the Host knows: whether a subject is enabled here, and the floors that need the file system. */
  readonly host: PermissionHost;
  /** Tells the service its library file may have been replaced; the in-memory index is read again on next use. `check` never touches the disk. */
  readonly invalidations?: (stale: () => void) => () => void;
  /** Tells the service a call ended, so unspent one-time grants bound to it are dropped; a one-time grant never outlives its call. */
  readonly callEnded?: (ended: (callId: string) => void) => () => void;
  readonly now?: () => Date;
}

/**
 * A permission library of its own in memory, for a Host that holds nothing of the person's (no Home): the same table and rules as the
 * Home's, gone when the Host closes it. Opens at first question so forwarding processes never open SQLite (C-12).
 */
export function memoryPermissionDatabase(): { readonly database: PermissionDatabase; close(): void } {
  let library: DatabaseSync | undefined, closed = false;
  const open = () => {
    if (closed) throw new Error("The Host's permission library is closed");
    if (library) return library;
    library = new DatabaseSync(":memory:");
    library.exec(PERMISSIONS_HOME_TABLES.schema);
    return library;
  };
  return { database: work => work(open()), close: () => { closed = true; library?.close(); } };
}

/**
 * The one unified permission service (specs/slimming-and-unified-permissions §2.2–§2.4). Lasting grants live in one table and an
 * in-memory index; `check` never touches the disk. Only the person's revocation removes an allow, and it tells `onRevoked` before
 * returning (C-09). Uninstalling, reinstalling, restarting or upgrading removes nothing.
 */
export interface CopyGrantsOptions {
  /** When provided, only `allow` grants whose capability is in this set are copied (C-11); `deny` grants always carry over. */
  readonly capabilities?: readonly string[];
}

export type PermissionSyncOp =
  | { readonly kind: "toggle"; readonly input: Parameters<UnifiedPermissionService["patchToggle"]>[1] }
  | { readonly kind: "answer"; readonly input: Parameters<UnifiedPermissionService["setAnswer"]>[1] }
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
  /** Atomic batch of toggle/revoke/store operations in one transaction; awaits any shutdowns registered via `onRevoked` (`confirmWithdrawal`). */
  apply(caller: PermissionCaller, ops: readonly PermissionSyncOp[]): Promise<void>;
  /** Updates non-authorizing audit metadata (`coverage_json`) on an existing stored allow row; returns false if the grant no longer exists. */
  updateGrantCoverageSync(grantId: string, update: (current: Readonly<Record<string, unknown>> | undefined) => Readonly<Record<string, unknown>>): boolean;
  /**
   * Ends what a person let run by itself (`capability.runsByItself`), and nothing else, without the person: its plugin says that the work is no
   * longer what they agreed to, or is gone. It only takes away (C-05 is about who may give); `onRevoked` hears it like any other (C-09).
   */
  endUnattended(grantId: string): Promise<void>;
  /** Hears of lasting grants given and of those that stand no more, once each write is committed; there may be nothing left of one to read back. */
  onChanged(listener: (changes: readonly PermissionChange[]) => void): () => void;
  /** Monotonic revocation counter bumped on every committed revocation (`C-09`), so in-flight calls reject same-value regrants without leaking listeners. */
  revocationEpoch(): number;
  /** Whether `(scopeKey, subjectKey, capability)` saw any committed revocation strictly after `epoch`; with `prefix`, whether any capability that begins so did. */
  revokedSince(epoch: number, scopeKey: PermissionScopeKey, subjectKey: string, capability: string | { readonly prefix: string }): boolean;
};

/**
 * One lasting grant given or taken back (`onChanged`): by the person, or by the Host for work that ended by itself. The grant of a consent
 * keeps when it was given and taken back itself, and what an install's consent opened is the install's: neither is told here.
 */
export interface PermissionChange { readonly change: "granted" | "revoked"; readonly by: "person" | "host"; readonly record: PermissionGrantRecord }

/** The process warning code a failing `onRevoked` or `onChanged` listener is reported with; what was written stands. */
const REVOKE_LISTENER_FAILED = "MOLIS_PERMISSION_REVOKE_LISTENER_FAILED";
/** Only the person's own act on this very item lifts an explicit deny; an install's consent, a new task or a copied grant never does. */
const PERSON_SOURCES: ReadonlySet<string> = new Set(["ui_toggle", "approval_card", "os_picker"]);
/** The runtime's own identity holds no lasting grant (C-11): its key is one string for every call it makes. */
const SYSTEM_SUBJECT = subjectKeyOf({ kind: "system" });

interface Row {
  grant_id: string; scope_key: string; subject_key: string; capability: string; effect: PermissionAnswer;
  origin: "action_as_grant" | "explicit_grant"; source: string | null; subject_label_json: string | null; coverage_json: string | null; created_at: string;
}
type RevokedGrant = Pick<Row, "scope_key" | "subject_key" | "capability" | "grant_id">;
interface Slot { allow?: Row; ask?: Row; deny?: Row }
interface OnceGrant { readonly grantId: string; readonly scopeKey: PermissionScopeKey; readonly subjectKey: string; readonly capability: string; readonly callId: string }
interface ConversationGrant { readonly grantId: string; readonly scopeKey: PermissionScopeKey; readonly subjectKey: string; readonly capability: string; readonly conversationId: string; readonly createdAt: string }
type RevokeListener = Parameters<UnifiedPermissionService["onRevoked"]>[0];

interface GrantState {
  readonly now: () => Date;
  readonly database: PermissionDatabase;
  readonly listeners: Set<RevokeListener>;
  readonly changeListeners: Set<(changes: readonly PermissionChange[]) => void>;
  readonly onceGrants: Map<string, OnceGrant>;
  /** "This conversation" answers on the personal-space card (S-mcp-personal-binding), by grant id; memory only, gone on restart. */
  readonly conversationGrants: Map<string, ConversationGrant>;
  readonly conversationIndex: Map<string, string>;
  readonly lastRevokedAt: Map<string, number>;
  index: Map<string, Slot>;
  byId: Map<string, Row>;
  loaded: boolean;
  revocationSeq: number;
  /** The allows the open write takes away; they are told once it commits, never before (a rolled-back revocation revoked nothing). */
  revoking: RevokedGrant[] | undefined;
  /** The allows the open write gives, told the same way. */
  granting: Row[] | undefined;
}

const keyOf = (scopeKey: string, subjectKey: string, capability: string) => `${scopeKey}\u0000${subjectKey}\u0000${capability}`;
const conversationKey = (key: string, conversationId: string) => `${key}\u0000${conversationId}`;
/** Durable revocation/tombstone state (`S-77`): direct `revoke()` transitions `allow` in-place to `deny` and never hard-deletes a `deny`. */
const preserveDeny = (capability: string) => capability.startsWith("plugin:consent:");
/** What the Host may end without the person, since ending it only takes something away: work let run by itself, and renewing a trial that is over. */
const ENDED_BY_HOST: ReadonlySet<string> = new Set([capabilities.runsByItself, capabilities.renewTrial]);
const forbidden = (floor: string, message: string, text_key: string) => new ActionError("actions.forbidden", message, { text_key, details: { floor } });
const requirePerson = (caller: PermissionCaller): void => {
  if (!isDirectHuman(caller)) throw forbidden("C-05", "Permission changes require the direct user", "workbench.permissions.error.edit-person-only");
};
const text = (value: unknown): string => {
  if (typeof value !== "string") throw new Error("permission_grants row out of shape");
  return value;
};
const textOrNull = (value: unknown): string | null => (value === null ? null : text(value));
const scopeOf = (key: string): PermissionScope => key === "home" ? { kind: "home" } : { kind: "partition", partitionId: key.slice("partition:".length) };
const view = (row: Row): GrantView => ({
  grantId: row.grant_id, origin: row.origin,
  ...(row.capability === capabilities.mcpTrustAnnotations && row.coverage_json ? { mcpIdentity: JSON.parse(row.coverage_json).identity } : {}),
});
const optionalGrantMeta = (row: Row) => ({
  ...(row.source === null ? {} : { source: row.source as PermissionGrantRecord["source"] & string }),
  ...(row.subject_label_json === null ? {} : { subjectLabel: JSON.parse(row.subject_label_json) }),
  ...(row.coverage_json === null ? {} : { coverage: JSON.parse(row.coverage_json) }),
});
const recordOf = (row: Row): PermissionGrantRecord => ({
  lifespan: "permanent", grantId: row.grant_id, scope: scopeOf(row.scope_key), subjectKey: row.subject_key, capability: row.capability,
  effect: row.effect, origin: row.origin, createdAt: row.created_at, ...optionalGrantMeta(row),
});

function parseRecordJson(raw: string | null): Record<string, unknown> | undefined {
  const parsed = parseJson<unknown>(raw, undefined);
  return isRecord(parsed) ? parsed : undefined;
}

function revokedConsentCoverage(raw: string | null, at: string): Record<string, unknown> | undefined {
  const record = parseRecordJson(raw);
  return record ? { ...record, revoked_at: typeof record.revoked_at === "string" ? record.revoked_at : at } : undefined;
}

/** A stored row read back: the table's CHECK constraints already hold the values, this only gives them their types. */
function rowOf(raw: Record<string, unknown>): Row {
  const effect = text(raw.effect), origin = text(raw.origin);
  if ((effect !== "allow" && effect !== "ask" && effect !== "deny") || (origin !== "action_as_grant" && origin !== "explicit_grant")) {
    throw new Error("permission_grants row out of shape");
  }
  return {
    grant_id: text(raw.grant_id), scope_key: text(raw.scope_key), subject_key: text(raw.subject_key), capability: text(raw.capability), effect, origin,
    source: textOrNull(raw.source), subject_label_json: textOrNull(raw.subject_label_json), coverage_json: textOrNull(raw.coverage_json), created_at: text(raw.created_at),
  };
}

/** The transaction and revocation dispatch stay synchronous. The caller receives confirmation after its workers exit. */
async function confirmWithdrawal<T>(change: (pending: Promise<void>[]) => T): Promise<T> {
  const pending: Promise<void>[] = [];
  const result = change(pending);
  await Promise.all(pending);
  return result;
}

function rememberRow(state: GrantState, row: Row): void {
  const key = keyOf(row.scope_key, row.subject_key, row.capability), slot = state.index.get(key) ?? {};
  slot[row.effect] = row;
  state.index.set(key, slot);
  state.byId.set(row.grant_id, row);
}

function forgetRow(state: GrantState, row: Row): void {
  const key = keyOf(row.scope_key, row.subject_key, row.capability), slot = state.index.get(key);
  if (slot?.[row.effect]?.grant_id === row.grant_id) delete slot[row.effect];
  if (slot && !slot.allow && !slot.ask && !slot.deny) state.index.delete(key);
  state.byId.delete(row.grant_id);
}

function withGrantDb<T>(state: GrantState, work: (db: DatabaseSync) => HomeDatabaseResult<T>): T {
  return state.database<T>(db => {
    if (!state.loaded) {
      state.index = new Map();
      state.byId = new Map();
      for (const raw of db.prepare("SELECT * FROM permission_grants").all()) rememberRow(state, rowOf(raw));
      state.loaded = true;
    }
    return work(db);
  });
}

const ensureLoaded = (state: GrantState) => { if (!state.loaded) withGrantDb(state, () => undefined); };

function emitRevocations(state: GrantState, rows: readonly RevokedGrant[], pending?: Promise<void>[]): void {
  if (rows.length > 0) {
    state.revocationSeq += 1;
    for (const row of rows) state.lastRevokedAt.set(keyOf(row.scope_key, row.subject_key, row.capability), state.revocationSeq);
  }
  const listenerFailures: unknown[] = [];
  for (const row of rows) {
    const event: PermissionRevokedEvent = { scopeKey: row.scope_key as PermissionScopeKey, subjectKey: row.subject_key, capability: row.capability, grantId: row.grant_id };
    for (const listener of [...state.listeners]) {
      try { listener(event, pending && (ended => { pending.push(ended); })); }
      catch (error) { listenerFailures.push(error); }
    }
  }
  for (const error of listenerFailures) listenerFailed("onRevoked", error);
}

const listenerFailed = (which: string, error: unknown) => process.emitWarning(`a listener of ${which} failed: ${errorMessage(error)}`,
  { code: REVOKE_LISTENER_FAILED, detail: error instanceof Error ? error.stack : undefined });

function emitChanges(state: GrantState, by: PermissionChange["by"], granted: readonly PermissionGrantRecord[], revoked: readonly PermissionGrantRecord[]): void {
  const told = (change: PermissionChange["change"], records: readonly PermissionGrantRecord[]): PermissionChange[] => records
    .filter(record => !preserveDeny(record.capability) && record.source !== "install_consent").map(record => ({ change, by, record }));
  const changes = [...told("revoked", revoked), ...told("granted", granted)];
  if (changes.length) for (const listener of [...state.changeListeners]) {
    try { listener(changes); } catch (error) { listenerFailed("onChanged", error); }
  }
}

const conversationRecord = (grant: ConversationGrant): PermissionGrantRecord => ({ lifespan: "conversation", conversationId: grant.conversationId, grantId: grant.grantId,
  scope: scopeOf(grant.scopeKey), subjectKey: grant.subjectKey, capability: grant.capability, effect: "allow", origin: "explicit_grant", createdAt: grant.createdAt, source: "approval_card" });

function removeRow(state: GrantState, db: DatabaseSync, row: Row): void {
  if (!state.revoking) throw new Error("permission_grants is changed only inside a write");
  db.prepare("DELETE FROM permission_grants WHERE grant_id = ?").run(row.grant_id);
  forgetRow(state, row);
  if (row.effect === "allow") state.revoking.push(row);
}

function stageTransientRevocations(state: GrantState, scopeKey: string, subjectKey: string, capability: string): void {
  // Invalidate the matching temporary authorizations on commit, even if the person later removes this refusal.
  for (const grant of [...state.onceGrants.values(), ...state.conversationGrants.values()]) {
    if (grant.scopeKey === scopeKey && grant.subjectKey === subjectKey && grant.capability === capability
      && !state.revoking!.some(row => row.grant_id === grant.grantId)) {
      state.revoking!.push({ scope_key: scopeKey, subject_key: subjectKey, capability, grant_id: grant.grantId });
    }
  }
}

function forgetConversation(state: GrantState, grantId: string): ConversationGrant | undefined {
  const grant = state.conversationGrants.get(grantId);
  if (!grant) return undefined;
  state.conversationGrants.delete(grantId);
  state.conversationIndex.delete(conversationKey(keyOf(grant.scopeKey, grant.subjectKey, grant.capability), grant.conversationId));
  return grant;
}

function storeRow(state: GrantState, db: DatabaseSync, input: PermissionGrantInput, effect: PermissionAnswer,
  liftsDeny = PERSON_SOURCES.has(input.source ?? ""), explicitGrantId?: string): Row {
  if (effect === "allow" && input.subjectKey === SYSTEM_SUBJECT) throw forbidden("C-11", "System subject cannot hold a persistent grant", "workbench.permissions.error.once-only");
  // Sending out or deleting is never allowed by default (C-08): only per-action grants may allow them.
  if (effect === "allow" && (input.capability === capabilities.byDefault("external_send") || input.capability === capabilities.byDefault("destructive"))) {
    throw new ActionError("actions.input_invalid", `Capability ${input.capability} cannot be allowed by default`, { text_key: "common.error.invalid" });
  }
  const scopeKey = permissionScopeKey(input.scope), slot = state.index.get(keyOf(scopeKey, input.subjectKey, input.capability));
  if (effect !== "allow") stageTransientRevocations(state, scopeKey, input.subjectKey, input.capability);
  const opposite = slot?.[effect === "allow" ? "deny" : "allow"];
  // Remove what it replaces before inserting so an allow→deny transition that preserves the same grant_id (e.g. consent revoke) has no PK collision; `onRevoked` fires after COMMIT.
  for (const other of ["allow", "ask", "deny"] as const) if (other !== effect && slot?.[other] && (effect === "deny" || liftsDeny)) removeRow(state, db, slot[other]);
  let row = state.index.get(keyOf(scopeKey, input.subjectKey, input.capability))?.[effect];
  if (row && effect === "allow" && row.capability === capabilities.mcpTrustAnnotations && input.coverage !== undefined) {
    if (row.coverage_json !== JSON.stringify(input.coverage)) {
      // Supersede an active allow atomically inside this transaction so `onRevoked` fires after COMMIT (`C-09`, `C-12`).
      removeRow(state, db, row);
      row = undefined;
    }
  }
  if (!row) {
    row = {
      grant_id: explicitGrantId ?? randomUUID(), scope_key: scopeKey, subject_key: input.subjectKey, capability: input.capability, effect, origin: input.origin,
      source: input.source ?? null, subject_label_json: input.subjectLabel === undefined ? null : JSON.stringify(input.subjectLabel),
      coverage_json: input.coverage === undefined ? null : JSON.stringify(input.coverage), created_at: state.now().toISOString(),
    };
    db.prepare(`INSERT INTO permission_grants (grant_id, scope_key, subject_key, capability, effect, origin, source, subject_label_json, coverage_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.grant_id, row.scope_key, row.subject_key, row.capability, row.effect, row.origin, row.source,
      row.subject_label_json, row.coverage_json, row.created_at);
    rememberRow(state, row);
    if (effect === "allow") state.granting!.push(row);
    // A newly recorded explicit deny, or "ask every time", revokes whatever relied on default, inherited, once, or conversation access (C-09).
    if (effect !== "allow" && !opposite) state.revoking!.push(row);
  } else if (input.coverage !== undefined) {
    const nextCoverage = JSON.stringify(input.coverage);
    if (row.coverage_json !== nextCoverage) {
      db.prepare("UPDATE permission_grants SET coverage_json = ? WHERE grant_id = ?").run(nextCoverage, row.grant_id);
      row = { ...row, coverage_json: nextCoverage };
      rememberRow(state, row);
      // What it covers now was agreed to now.
      if (effect === "allow") state.granting!.push(row);
    }
  }
  return row;
}

/** One transaction on the library. Failed writes leave the index invalidated; revocations emit only after commit. */
function writeGrants<T>(state: GrantState, work: (db: DatabaseSync) => HomeDatabaseResult<T>, pending?: Promise<void>[], by: PermissionChange["by"] = "person"): T {
  const revoked: RevokedGrant[] = [], granted: Row[] = [];
  state.revoking = revoked; state.granting = granted;
  let result: T;
  try {
    result = withGrantDb<T>(state, db => homeTransaction<T>(db, () => work(db), PERMISSIONS_HOME_TABLES.owner) as HomeDatabaseResult<T>);
  } catch (error) {
    state.loaded = false;
    throw error;
  } finally {
    state.revoking = state.granting = undefined;
  }
  const over = revoked.flatMap(row => {
    state.onceGrants.delete(row.grant_id);
    const conversation = forgetConversation(state, row.grant_id);
    return conversation ? [conversationRecord(conversation)] : "effect" in row ? [recordOf(row as Row)] : [];
  });
  emitRevocations(state, revoked, pending);
  emitChanges(state, by, granted.map(recordOf), over);
  return result;
}

function applyToggleInTx(state: GrantState, db: DatabaseSync, input: Parameters<UnifiedPermissionService["patchToggle"]>[1]): void {
  if (input.enabled) {
    storeRow(state, db, { scope: input.scope, subjectKey: input.subjectKey, capability: input.capability, origin: "action_as_grant", source: "ui_toggle" }, "allow");
    return;
  }
  const scopeKey = permissionScopeKey(input.scope), slot = state.index.get(keyOf(scopeKey, input.subjectKey, input.capability));
  stageTransientRevocations(state, scopeKey, input.subjectKey, input.capability);
  if (ruleOf(input.capability).staysOff) {
    storeRow(state, db, { scope: input.scope, subjectKey: input.subjectKey, capability: input.capability, origin: "explicit_grant", source: "ui_toggle" }, "deny");
  } else if (slot?.allow) removeRow(state, db, slot.allow);
}

function sameActionGrant(asked: string, candidate: string): boolean {
  const prefix = capabilities.action("");
  if (!candidate.startsWith(prefix)) return false;
  const target = actionReferenceOfGrant(asked);
  if (!target) {
    const capId = asked.slice(prefix.length);
    return candidate === asked || actionReferenceOfGrant(candidate)?.capability_id === capId;
  }
  const ref = actionReferenceOfGrant(candidate);
  if (ref) return ref.provider_id === target.provider_id && ref.capability_id === target.capability_id && (target.object === undefined || ref.object === target.object);
  return candidate === capabilities.action(target.capability_id);
}

const isAgentActionSubject = (subjectKey: string): boolean =>
  subjectKey === "assistant" || subjectKey === ALL_AGENTS_SUBJECT_KEY || subjectKey.startsWith("plugin:");

function applyAnswerInTx(state: GrantState, db: DatabaseSync, { answer, ...key }: Parameters<UnifiedPermissionService["setAnswer"]>[1]): void {
  const scopeKey = permissionScopeKey(key.scope);
  const slot = state.index.get(keyOf(scopeKey, key.subjectKey, key.capability)), rows = [slot?.deny, slot?.ask, slot?.allow].filter(row => row !== undefined);
  if (answer === null) { for (const row of rows) removeRow(state, db, row); return; }
  // Setting "ask every time" for all AIs in Home clears prior lasting allows for built-in AI subjects on the same action across spaces and accounts in the same transaction (C-09).
  if (answer === "ask" && key.scope.kind === "home" && key.subjectKey === ALL_AGENTS_SUBJECT_KEY && key.capability.startsWith(capabilities.action(""))) {
    for (const row of [...state.byId.values()]) {
      if (row.effect === "allow" && isAgentActionSubject(row.subject_key) && sameActionGrant(key.capability, row.capability)
        && !(row.scope_key === scopeKey && row.subject_key === key.subjectKey && row.capability === key.capability)) {
        removeRow(state, db, row);
      }
    }
  }
  // Another answer to the same question: what it is called and what it covers stay with it.
  const { subjectLabel, coverage } = rows[0] ? optionalGrantMeta(rows[0]) : {} as ReturnType<typeof optionalGrantMeta>;
  storeRow(state, db, { ...key, origin: "explicit_grant", source: "ui_toggle", ...(subjectLabel === undefined ? {} : { subjectLabel }), ...(coverage === undefined ? {} : { coverage }) }, answer);
}

function applyRevokeInTx(state: GrantState, db: DatabaseSync, grantId: string): void {
  const row = state.byId.get(grantId);
  if (!row) return;
  if (preserveDeny(row.capability)) {
    if (row.effect === "deny") return;
    const at = state.now().toISOString();
    const coverage = revokedConsentCoverage(row.coverage_json, at);
    storeRow(state, db, { scope: scopeOf(row.scope_key), subjectKey: row.subject_key, capability: row.capability, origin: "explicit_grant",
      source: "ui_toggle", ...(coverage === undefined ? {} : { coverage }) }, "deny", true, row.grant_id);
    return;
  }
  if (row.effect === "allow" && ruleOf(row.capability).staysOff) {
    applyToggleInTx(state, db, { scope: scopeOf(row.scope_key), subjectKey: row.subject_key, capability: row.capability, enabled: false });
  } else removeRow(state, db, row);
}

function checkBeforeStore(state: GrantState, db: DatabaseSync,
  input: Pick<PermissionGrantInput, "scope" | "subjectKey" | "capability">,
  assertBeforeStore?: (current: PermissionGrantRecord | undefined) => void): void {
  if (!assertBeforeStore) return;
  const scopeKey = permissionScopeKey(input.scope);
  const rows = db.prepare("SELECT * FROM permission_grants WHERE scope_key = ? AND subject_key = ? AND capability = ?")
    .all(scopeKey, input.subjectKey, input.capability).map(rowOf);
  // A conditional store must compare and replace the rows in this transaction, including a denial written by another owner.
  const cached = state.index.get(keyOf(scopeKey, input.subjectKey, input.capability));
  if (cached?.allow) forgetRow(state, cached.allow);
  if (cached?.ask) forgetRow(state, cached.ask);
  if (cached?.deny) forgetRow(state, cached.deny);
  for (const row of rows) rememberRow(state, row);
  const current = rows.find(row => row.effect === "deny") ?? rows.find(row => row.effect === "ask") ?? rows[0];
  requireSynchronous(assertBeforeStore(current && recordOf(current)));
}

async function recordGrantImpl(state: GrantState, caller: PermissionCaller, input: PermissionGrantInput,
  assertBeforeStore?: (current: PermissionGrantRecord | undefined) => void): Promise<{ readonly grantId: string; readonly lifespan: GrantLifespan }> {
  requirePerson(caller);
  const lifespan: GrantLifespan = input.lifespan ?? "permanent", effect = input.effect ?? "allow";
  const check = (db: DatabaseSync) => checkBeforeStore(state, db, input, assertBeforeStore);
  if (input.lifespan === "once") {
    if (effect !== "allow") throw new ActionError("actions.input_invalid", "One-time grants cannot deny access", { text_key: "workbench.permissions.error.persistent-denial" });
    if (typeof input.call_id !== "string" || input.call_id === "") throw new ActionError("actions.input_invalid", "One-time grant requires a call ID", { text_key: "common.error.invalid" });
    const grantId = randomUUID();
    if (assertBeforeStore) withGrantDb(state, check);
    state.onceGrants.set(grantId, { grantId, scopeKey: permissionScopeKey(input.scope), subjectKey: input.subjectKey, capability: input.capability, callId: input.call_id });
    return { grantId, lifespan };
  }
  if (input.lifespan === "conversation") {
    if (effect !== "allow") throw new ActionError("actions.input_invalid", "Conversation grants cannot deny access", { text_key: "workbench.permissions.error.persistent-denial" });
    if (input.capability !== capabilities.clientUse || !input.subjectKey.startsWith("mcp_client:") || !isExternalRuntimeClient(input.subjectKey.slice("mcp_client:".length))
      || input.scope.kind !== "partition" || input.scope.partitionId !== PERSONAL_SPACE_PROJECT_ID) {
      throw new ActionError("actions.input_invalid", "Conversation grants require an external tool in personal space", { text_key: "workbench.permissions.error.conversation-tools-only" });
    }
    if (typeof input.conversation_id !== "string" || input.conversation_id === "") throw new ActionError("actions.input_invalid", "Conversation grant requires a conversation ID", { text_key: "common.error.invalid" });
    const scopeKey = permissionScopeKey(input.scope), key = conversationKey(keyOf(scopeKey, input.subjectKey, input.capability), input.conversation_id);
    if (assertBeforeStore) withGrantDb(state, check);
    const existing = state.conversationIndex.get(key);
    if (existing) return { grantId: existing, lifespan };
    const grantId = randomUUID();
    state.conversationGrants.set(grantId, { grantId, scopeKey, subjectKey: input.subjectKey, capability: input.capability, conversationId: input.conversation_id, createdAt: state.now().toISOString() });
    state.conversationIndex.set(key, grantId);
    emitChanges(state, "person", [conversationRecord(state.conversationGrants.get(grantId)!)], []);
    return { grantId, lifespan };
  }
  const row = await confirmWithdrawal(pending => writeGrants(state, db => { check(db); return storeRow(state, db, input, effect); }, pending));
  return { grantId: row.grant_id, lifespan };
}

function applySyncImpl(state: GrantState, caller: PermissionCaller, ops: readonly PermissionSyncOp[], pending?: Promise<void>[]): void {
  requirePerson(caller);
  if (ops.length === 0) return;
  const decided = (db: DatabaseSync, { scope, subjectKey, capability }: PermissionGrantInput) =>
    db.prepare("SELECT 1 FROM permission_grants WHERE scope_key = ? AND subject_key = ? AND capability = ?")
      .get(permissionScopeKey(scope), subjectKey, capability);
  if (ops.every(op => op.kind === "store" && op.ifAbsent) &&
    withGrantDb(state, db => ops.every(op => op.kind === "store" && decided(db, op.input)))) return;
  const transient = new Map<string, RevokedGrant>(), dbOps: PermissionSyncOp[] = [];
  for (const op of ops) {
    if (op.kind === "revoke") {
      const once = state.onceGrants.get(op.grantId) ?? state.conversationGrants.get(op.grantId);
      if (once) {
        transient.set(op.grantId, { scope_key: once.scopeKey, subject_key: once.subjectKey, capability: once.capability, grant_id: op.grantId });
        continue;
      }
    }
    dbOps.push(op);
  }
  if (dbOps.length > 0) {
    writeGrants(state, db => {
      state.revoking!.push(...transient.values());
      for (const op of dbOps) {
        if (op.kind === "toggle") applyToggleInTx(state, db, op.input);
        else if (op.kind === "answer") applyAnswerInTx(state, db, op.input);
        else if (op.kind === "store") {
          // C-09: an install or enable preserves either decision, including one just committed by another Home writer.
          if (op.ifAbsent && (decided(db, op.input) || op.ifAbsent() !== true)) continue;
          storeRow(state, db, op.input, op.effect ?? op.input.effect ?? "allow", op.liftsDeny, op.grantId);
        } else applyRevokeInTx(state, db, op.grantId);
      }
    }, pending);
  } else if (transient.size) {
    const over = [...transient.keys()].flatMap(id => { state.onceGrants.delete(id); return forgetConversation(state, id) ?? []; });
    emitRevocations(state, [...transient.values()], pending);
    emitChanges(state, "person", [], over.map(conversationRecord));
  }
}

async function copyGrantsImpl(state: GrantState, caller: PermissionCaller, from: PluginUuid, to: PluginUuid, copyOptions?: CopyGrantsOptions): Promise<number> {
  requirePerson(caller);
  const allowed = copyOptions?.capabilities ? new Set(copyOptions.capabilities) : undefined;
  return confirmWithdrawal(pending => writeGrants(state, db => {
    const source = pluginSubjectKey(from), target = pluginSubjectKey(to);
    const sourceRows = [...state.byId.values()].filter(row => row.subject_key === source);
    // Copy `deny` before `allow` so a source deny blocks a same-key allow, never storing a stray `allow` beside a `deny` (C-09).
    const ordered = (["deny", "ask", "allow"] as const).flatMap(effect => sourceRows.filter(row => row.effect === effect));
    let copied = 0;
    for (const row of ordered) {
      if (row.capability.startsWith("plugin:read-predecessor:") || row.capability.startsWith("plugin:consent:") || row.capability.startsWith("plugin:dir:") || row.capability === capabilities.renewTrial) continue;
      if (row.effect === "allow" && allowed && !allowed.has(row.capability)) continue;
      const slot = state.index.get(keyOf(row.scope_key, target, row.capability));
      if (row.effect === "allow" && (slot?.deny || slot?.ask)) continue;
      const before = slot?.[row.effect];
      storeRow(state, db, { scope: scopeOf(row.scope_key), subjectKey: target, capability: row.capability, origin: row.origin,
        ...optionalGrantMeta(row) }, row.effect, false);
      if (!before) copied += 1;
    }
    return copied;
  }, pending));
}

async function listGrantsPage(state: GrantState, caller: ActionCallContext, query: PermissionGrantQuery, page?: PageRequest): Promise<Page<PermissionGrantRecord>> {
  return withGrantDb(state, db => {
    if (!isDirectHuman(caller)) throw forbidden("C-11", "Permission listing requires the direct user", "workbench.permissions.error.read-person-only");
    const where: string[] = [], values: string[] = [];
    const filter = (clause: string, ...bound: string[]) => { where.push(clause); values.push(...bound); };
    if (query.scopeKey !== undefined) filter("scope_key = ?", query.scopeKey);
    if (query.subjectKey !== undefined) filter("subject_key = ?", query.subjectKey);
    if (query.capabilityPrefix !== undefined) filter("substr(capability, 1, length(?)) = ?", query.capabilityPrefix, query.capabilityPrefix);
    if (query.effect !== undefined) filter("effect = ?", query.effect);
    const size = pageSize(page?.page_size, Number.MAX_SAFE_INTEGER);
    const cursor = pageCursor(["text", "text"], pageCaller(caller), ["permission-grants", ...where, ...values]);
    const after = cursor.decode(page?.cursor);
    if (after) filter("(created_at, grant_id) > (?, ?)", ...after);
    const rows = db.prepare(`SELECT * FROM permission_grants WHERE ${where.join(" AND ") || "1"} ORDER BY created_at, grant_id LIMIT ?`)
      .all(...values, BigInt(size) + 1n).map(raw => recordOf(rowOf(raw)));
    for (const grant of state.conversationGrants.values()) {
      if ((query.scopeKey !== undefined && query.scopeKey !== grant.scopeKey) || (query.subjectKey !== undefined && query.subjectKey !== grant.subjectKey)
        || (query.capabilityPrefix !== undefined && !grant.capability.startsWith(query.capabilityPrefix)) || query.effect !== undefined && query.effect !== "allow") continue;
      if (after && (grant.createdAt < after[0] || (grant.createdAt === after[0] && grant.grantId <= after[1]))) continue;
      rows.push({ lifespan: "conversation", conversationId: grant.conversationId, grantId: grant.grantId, createdAt: grant.createdAt,
        scope: scopeOf(grant.scopeKey), subjectKey: grant.subjectKey, capability: grant.capability, origin: "explicit_grant", effect: "allow", source: "approval_card" });
    }
    if (state.conversationGrants.size) rows.sort((a, b) => compareCodeUnits(a.createdAt, b.createdAt) || compareCodeUnits(a.grantId, b.grantId));
    return finishCursorPage(rows, size, row => cursor.encode(row.createdAt, row.grantId));
  });
}

function createAssetPublishing(state: GrantState, host: PermissionHost, lookup: GrantLookup, check: (request: PermissionCheckRequest) => PermissionDecision): AssetPublishingGrants {
  const requireRecorded = (partitionId: string, assetUuid: string, expected: "published" | "withdrawn") => {
    if (partitionId === PERSONAL_SPACE_PROJECT_ID || host.publishing?.(partitionId, assetUuid) !== expected) {
      throw expected === "published"
        ? forbidden("C-11", "Missing personal publication record", "workbench.permissions.error.publication-missing")
        : forbidden("C-11", "Missing personal withdrawal record", "workbench.permissions.error.withdrawal-missing");
    }
  };
  const assetPublishing: AssetPublishingGrants = {
    mayPublish: (caller, partitionId) => partitionId !== PERSONAL_SPACE_PROJECT_ID && check({
      scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subject: permissionSubjectOf(caller.principal), caller,
      capability: capabilities.spacePush(partitionId), effect: "local_write" }).verdict === "allow",
    readable: (partitionId, assetUuid) => {
      ensureLoaded(state);
      const held = lookup.find(permissionScopeKey({ kind: "partition", partitionId }), spaceSubjectKey(partitionId), capabilities.assetRead(assetUuid));
      return Boolean(held.allow && !held.deny) && host.publishing?.(partitionId, assetUuid) === "published";
    },
    allow: (partitionId, assetUuid, caller) => {
      if (caller && !assetPublishing.mayPublish(caller, partitionId)) throw forbidden("C-11", "Publishing to project denied", "workbench.permissions.error.publish-denied");
      writeGrants(state, db => {
        requireRecorded(partitionId, assetUuid, "published");
        storeRow(state, db, { scope: { kind: "partition", partitionId }, subjectKey: spaceSubjectKey(partitionId), capability: capabilities.assetRead(assetUuid),
          origin: "action_as_grant", source: "ui_toggle" }, "allow", caller !== undefined && isDirectHuman(caller));
      });
    },
    withdraw: async (partitionId, assetUuid, caller) => {
      if (caller) requirePerson(caller);
      await confirmWithdrawal(pending => writeGrants(state, db => {
        requireRecorded(partitionId, assetUuid, "withdrawn");
        const allow = state.index.get(keyOf(permissionScopeKey({ kind: "partition", partitionId }), spaceSubjectKey(partitionId), capabilities.assetRead(assetUuid)))?.allow;
        if (allow) removeRow(state, db, allow);
      }, pending));
    },
  };
  return assetPublishing;
}

export function createPermissionService(options: PermissionServiceOptions): LocalPermissionService {
  const state: GrantState = {
    now: options.now ?? (() => new Date()), database: options.database, listeners: new Set(), changeListeners: new Set(),
    onceGrants: new Map(), conversationGrants: new Map(), conversationIndex: new Map(), lastRevokedAt: new Map(),
    index: new Map(), byId: new Map(), loaded: false, revocationSeq: 0, revoking: undefined, granting: undefined,
  };
  options.invalidations?.(() => { state.loaded = false; state.onceGrants.clear(); state.conversationGrants.clear(); state.conversationIndex.clear(); });
  options.callEnded?.(callId => { for (const [grantId, once] of state.onceGrants) if (once.callId === callId) state.onceGrants.delete(grantId); });
  const lookup: GrantLookup = {
    find: (scopeKey, subjectKey, capability) => {
      const slot = state.index.get(keyOf(scopeKey, subjectKey, capability));
      return { ...(slot?.allow ? { allow: view(slot.allow) } : {}), ...(slot?.ask ? { ask: view(slot.ask) } : {}), ...(slot?.deny ? { deny: view(slot.deny) } : {}) };
    },
    spendOnce: (grantId, key) => {
      const once = state.onceGrants.get(grantId);
      if (!once || once.scopeKey !== key.scopeKey || once.subjectKey !== key.subjectKey || once.capability !== key.capability || once.callId !== key.callId) return undefined;
      state.onceGrants.delete(grantId);
      return { grantId, origin: "explicit_grant" };
    },
    conversation: (scopeKey, subjectKey, capability, conversationId) => {
      const grantId = state.conversationIndex.get(conversationKey(keyOf(scopeKey, subjectKey, capability), conversationId));
      return grantId ? { grantId, origin: "explicit_grant" } : undefined;
    },
  };
  const check = (request: PermissionCheckRequest): PermissionDecision => {
    ensureLoaded(state);
    return evaluatePermission(request, options.host, lookup);
  };
  const setSpaceGrant = (partitionId: string, capability: string, effect: "allow" | "deny", pending?: Promise<void>[]) => {
    const scope: PermissionScope = { kind: "partition", partitionId }, subjectKey = spaceSubjectKey(partitionId);
    writeGrants(state, db => { storeRow(state, db, { scope, subjectKey, capability, origin: "action_as_grant", source: "ui_toggle" }, effect); }, pending);
  };
  const patchToggleSync = (caller: PermissionCaller, input: Parameters<UnifiedPermissionService["patchToggle"]>[1], pending?: Promise<void>[]) => {
    requirePerson(caller);
    writeGrants(state, db => { applyToggleInTx(state, db, input); }, pending);
  };
  const revokeSync = (caller: PermissionCaller, grantId: string, pending?: Promise<void>[]) => {
    requirePerson(caller);
    const conversation = forgetConversation(state, grantId), once = state.onceGrants.get(grantId) ?? conversation;
    if (once) {
      state.onceGrants.delete(grantId);
      emitRevocations(state, [{ scope_key: once.scopeKey, subject_key: once.subjectKey, capability: once.capability, grant_id: grantId }], pending);
      if (conversation) emitChanges(state, "person", [], [conversationRecord(conversation)]);
      return;
    }
    writeGrants(state, db => { applyRevokeInTx(state, db, grantId); }, pending);
  };
  const service: LocalPermissionService = {
    check,
    assetPublishing: createAssetPublishing(state, options.host, lookup, check),
    holdsService: ({ plugin_uuid, space, permission, effect, use }) => {
      const principal = { kind: "plugin", plugin_uuid } as const, capability = capabilities.service(permission);
      const asked = use === "read" && effect === "external_send" && !THIS_COMPUTER_SERVICES.includes(permission) ? "read" : effect;
      const ask = (scope: PermissionScope) => check({ scope, subject: { kind: "plugin", pluginUuid: plugin_uuid }, caller: { principal, project_id: space }, capability, effect: asked });
      const decision = ask(space ? { kind: "partition", partitionId: space } : { kind: "home" });
      if (decision.verdict === "allow" || space === null) return decision.verdict === "allow";
      if (decision.verdict === "deny" && (decision.reasonKey === "permissions.deny.explicit" || decision.floorId === "C-09")) return false;
      return ask({ kind: "home" }).verdict === "allow";
    },
    recordGrant: (caller, input, assertBeforeStore) => recordGrantImpl(state, caller, input, assertBeforeStore),
    recordActionGrant: async (caller, input, assertBeforeStore) => {
      requirePerson(caller);
      const row = await confirmWithdrawal(pending => writeGrants(state, db => {
        checkBeforeStore(state, db, input, assertBeforeStore);
        return storeRow(state, db, { ...input, origin: "action_as_grant" }, "allow");
      }, pending));
      return { grantId: row.grant_id };
    },
    copyGrantsFrom: (caller, from, to, copyOptions) => copyGrantsImpl(state, caller, from, to, copyOptions),
    setDirectoryAccess: async (caller, partitionId, dirId, mode) => {
      requirePerson(caller);
      await confirmWithdrawal(pending => setSpaceGrant(partitionId, capabilities.dirWrite(dirId), mode === "read-write" ? "allow" : "deny", pending));
    },
    directoryAccess: (partitionId, dirId) => {
      ensureLoaded(state);
      const slot = lookup.find(permissionScopeKey({ kind: "partition", partitionId }), spaceSubjectKey(partitionId), capabilities.dirWrite(dirId));
      return slot.deny ? "read-only" : slot.allow ? "read-write" : undefined;
    },
    setProjectTrustTier: async (caller, partitionId, tier) => {
      requirePerson(caller);
      await confirmWithdrawal(pending => setSpaceGrant(partitionId, capabilities.workspaceAuto, tier === "workspace-auto" ? "allow" : "deny", pending));
    },
    setAgentNetwork: async (caller, partitionId, open) => {
      requirePerson(caller);
      await confirmWithdrawal(pending => setSpaceGrant(partitionId, capabilities.agentNetwork, open ? "allow" : "deny", pending));
    },
    agentNetworkOpen: (partitionId) => {
      ensureLoaded(state);
      return !lookup.find(permissionScopeKey({ kind: "partition", partitionId }), spaceSubjectKey(partitionId), capabilities.agentNetwork).deny;
    },
    memoryUse: (partitionId, subjectKeys) => {
      ensureLoaded(state);
      const at = (scope: PermissionScope) => subjectKeys.map(key => lookup.find(permissionScopeKey(scope), key, capabilities.memoryUse));
      // The reader's own switch before its group's: set apart, it is what the settings page shows.
      const chosen = (scope: PermissionScope) => at(scope).reverse().find(slot => slot.deny || slot.allow);
      const own = chosen({ kind: "partition", partitionId }) ?? (partitionId === PERSONAL_SPACE_PROJECT_ID ? undefined : chosen({ kind: "home" }));
      return own ? !own.deny : partitionId !== PERSONAL_SPACE_PROJECT_ID || !subjectKeys.includes(ALL_MCP_CLIENTS_SUBJECT_KEY);
    },
    memoryCard: (cardId, subjectKeys) => {
      ensureLoaded(state);
      const slots = subjectKeys.map(key => lookup.find(permissionScopeKey({ kind: "home" }), key, capabilities.memoryCard(cardId)));
      return slots.some(slot => slot.deny) ? "deny" : slots.some(slot => slot.allow) ? "allow" : undefined;
    },
    patchToggleSync,
    revokeSync,
    applySync: (caller, ops) => applySyncImpl(state, caller, ops),
    apply: (caller, ops) => confirmWithdrawal(pending => applySyncImpl(state, caller, ops, pending)),
    updateGrantCoverageSync: (grantId, update) => writeGrants(state, db => {
      const row = state.byId.get(grantId);
      // D-22. Server identity is authorizing data, never editable by the audit-metadata path.
      if (!row || row.effect !== "allow" || row.capability === capabilities.mcpTrustAnnotations) return false;
      const currentCoverage = row.coverage_json === null ? undefined : JSON.parse(row.coverage_json) as Readonly<Record<string, unknown>>;
      const nextCoverage = JSON.stringify(update(currentCoverage));
      if (row.coverage_json !== nextCoverage) {
        db.prepare("UPDATE permission_grants SET coverage_json = ? WHERE grant_id = ?").run(nextCoverage, row.grant_id);
        rememberRow(state, { ...row, coverage_json: nextCoverage });
      }
      return true;
    }),
    endUnattended: grantId => confirmWithdrawal(pending => {
      ensureLoaded(state);
      if (!ENDED_BY_HOST.has(state.byId.get(grantId)?.capability ?? "")) return;
      writeGrants(state, db => { applyRevokeInTx(state, db, grantId); }, pending, "host");
    }),
    onChanged: listener => { state.changeListeners.add(listener); return () => { state.changeListeners.delete(listener); }; },
    revocationEpoch: () => state.revocationSeq,
    revokedSince: (epoch, scopeKey, subjectKey, capability) => typeof capability === "string" ? (state.lastRevokedAt.get(keyOf(scopeKey, subjectKey, capability)) ?? 0) > epoch
      : [...state.lastRevokedAt].some(([key, at]) => at > epoch && key.startsWith(keyOf(scopeKey, subjectKey, capability.prefix))),
    setAnswer: (caller, input) => confirmWithdrawal(pending => applySyncImpl(state, caller, [{ kind: "answer", input }], pending)),
    patchToggle: (caller, input) => confirmWithdrawal(pending => patchToggleSync(caller, input, pending)),
    revoke: (caller, grantId) => confirmWithdrawal(pending => revokeSync(caller, grantId, pending)),
    onRevoked: (listener) => {
      state.listeners.add(listener);
      return () => { state.listeners.delete(listener); };
    },
    revocationSignal: (filter, done) => {
      const controller = new AbortController();
      if (done?.aborted) return controller.signal;
      const stop = service.onRevoked(event => {
        if ((filter.scopeKey === undefined || filter.scopeKey === event.scopeKey) && (filter.subjectKey === undefined || filter.subjectKey === event.subjectKey)
          && (filter.capability === undefined || filter.capability === event.capability) && (filter.grantId === undefined || filter.grantId === event.grantId)) {
          stop();
          done?.removeEventListener("abort", stop);
          controller.abort(event);
        }
      });
      done?.addEventListener("abort", stop, { once: true });
      return controller.signal;
    },
    listGrantsSync: (query) => {
      ensureLoaded(state);
      const rows: PermissionGrantRecord[] = [];
      for (const row of state.byId.values()) {
        if ((query.scopeKey !== undefined && row.scope_key !== query.scopeKey)
          || (query.subjectKey !== undefined && row.subject_key !== query.subjectKey)
          || (query.capabilityPrefix !== undefined && !row.capability.startsWith(query.capabilityPrefix))
          || (query.effect !== undefined && row.effect !== query.effect)) continue;
        rows.push(recordOf(row));
      }
      return rows;
    },
    listGrants: (caller, query, page) => listGrantsPage(state, caller, query, page),
  };
  return service;
}
