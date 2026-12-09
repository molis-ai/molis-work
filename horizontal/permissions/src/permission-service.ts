import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  capability as capabilities, isDirectHuman, permissionScopeKey, subjectKeyOf,
  type GrantLifespan, type PermissionCaller, type PermissionGrantInput, type PermissionGrantQuery,
  type PermissionGrantRecord, type PermissionRevokedEvent, type PermissionScope, type PermissionScopeKey, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { isPluginUuid, pluginSubjectKey, type PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { homeTransaction, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";
import { evaluatePermission, spaceSubjectKey, type GrantLookup, type GrantView, type PermissionHost } from "./permission-evaluate.js";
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
interface Slot { allow?: Row; deny?: Row }
interface OnceGrant { readonly grantId: string; readonly scopeKey: PermissionScopeKey; readonly subjectKey: string; readonly capability: string; readonly callId: string }

const keyOf = (scopeKey: string, subjectKey: string, capability: string) => `${scopeKey}\u0000${subjectKey}\u0000${capability}`;
const view = (row: Row): GrantView => ({ grantId: row.grant_id, origin: row.origin });
const forbidden = (floor: string, message: string) => new ActionError("actions.forbidden", message, { details: { floor } });
/** Only the person's own act on this very item lifts an explicit deny; an install's consent, a new task or a copied grant never does. */
const PERSON_SOURCES: ReadonlySet<string> = new Set(["ui_toggle", "approval_card", "os_picker"]);
/** The runtime's own identity holds no lasting grant (C-11): its key is one string for every call it makes. */
const SYSTEM_SUBJECT = subjectKeyOf({ kind: "system" });

/** Every write is the person's decision, reached only through their own protected entries (C-05); anyone else is refused before it stores. */
function requirePerson(caller: PermissionCaller): void {
  if (!isDirectHuman(caller)) throw forbidden("C-05", "只有本人直接操作才能改授权");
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
    grantId: row.grant_id, scope: scopeOf(row.scope_key), subjectKey: row.subject_key, capability: row.capability, effect: row.effect,
    origin: row.origin, createdAt: row.created_at,
    ...(row.source === null ? {} : { source: row.source as PermissionGrantRecord["source"] & string }),
    ...(row.subject_label_json === null ? {} : { subjectLabel: JSON.parse(row.subject_label_json) }),
    ...(row.coverage_json === null ? {} : { coverage: JSON.parse(row.coverage_json) }),
  };
}

const encodeCursor = (row: Pick<Row, "created_at" | "grant_id">) => Buffer.from(JSON.stringify([row.created_at, row.grant_id])).toString("base64url");
function decodeCursor(cursor: string): [string, string] {
  const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  if (!Array.isArray(parsed) || parsed.length !== 2 || !parsed.every(part => typeof part === "string")) throw new ActionError("actions.input_invalid", "分页位置无效");
  return parsed as [string, string];
}

/**
 * The one unified permission service (specs/slimming-and-unified-permissions §2.2–§2.4). Lasting grants live in one table and an
 * in-memory index; `check` never touches the disk. Only the person's revocation (or a narrowing they choose) removes an allow, and it
 * tells `onRevoked` before returning (C-09). Uninstalling, reinstalling, restarting or upgrading removes nothing: there is no call for it.
 */
export interface SpacePermissionService extends UnifiedPermissionService {
  revokeNow(caller: import("@molis-ai/molis-work-contracts/platform/permissions").PermissionCaller, grantId: string): void;
  copyGrantsFromNow(caller: PermissionCaller, from: PluginUuid, to: PluginUuid, scope: PermissionScope): number;
  homeGrant(subjectKey: string, capability: string): PermissionGrantRecord | undefined;
  recordActionGrantNow(caller: import("@molis-ai/molis-work-contracts/platform/permissions").PermissionCaller,
    input: import("@molis-ai/molis-work-contracts/platform/permissions").PermissionActionGrantInput): { grantId: string };
  spaceGrant(partitionId: string, capability: string): "allow" | "deny" | undefined;
  sharedPartitions(): readonly string[];
}

export function createPermissionService(options: PermissionServiceOptions): SpacePermissionService {
  const now = options.now ?? (() => new Date());
  const listeners = new Set<(event: PermissionRevokedEvent) => void>();
  const onceGrants = new Map<string, OnceGrant>();
  let index = new Map<string, Slot>(), byId = new Map<string, Row>(), loaded = false;
  options.invalidations?.(() => { loaded = false; });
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
  function emit(rows: readonly Pick<Row, "scope_key" | "subject_key" | "capability" | "grant_id">[]) {
    const failures: unknown[] = [];
    for (const row of rows) {
      const event: PermissionRevokedEvent = { scopeKey: row.scope_key as PermissionScopeKey, subjectKey: row.subject_key, capability: row.capability, grantId: row.grant_id };
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch (error) {
          failures.push(error);
        }
      }
    }
    for (const error of failures) {
      process.emitWarning(`a listener of onRevoked failed: ${error instanceof Error ? error.message : String(error)}`,
        { code: REVOKE_LISTENER_FAILED, detail: error instanceof Error ? error.stack : undefined });
    }
  }
  /** The allows the open write takes away; they are told once it commits, never before (a rolled-back revocation revoked nothing). */
  let revoking: Row[] | undefined;
  /** Deletes a stored row; an allow going away is a revocation, heard as soon as the write commits. */
  function remove(db: DatabaseSync, row: Row) {
    if (!revoking) throw new Error("permission_grants is changed only inside a write");
    db.prepare("DELETE FROM permission_grants WHERE grant_id = ?").run(row.grant_id);
    forget(row);
    if (row.effect === "allow") revoking.push(row);
  }
  function store(db: DatabaseSync, input: PermissionGrantInput, effect: "allow" | "deny", liftsDeny = PERSON_SOURCES.has(input.source ?? "")): Row {
    if (effect === "allow" && input.subjectKey === SYSTEM_SUBJECT) throw forbidden("C-11", `${input.subjectKey} 不能持有长期授权，只能放行这一次`);
    const scopeKey = permissionScopeKey(input.scope), slot = index.get(keyOf(scopeKey, input.subjectKey, input.capability));
    const opposite = slot?.[effect === "allow" ? "deny" : "allow"];
    let row = slot?.[effect];
    if (!row) {
      row = {
        grant_id: randomUUID(), scope_key: scopeKey, subject_key: input.subjectKey, capability: input.capability, effect, origin: input.origin,
        source: input.source ?? null, subject_label_json: input.subjectLabel === undefined ? null : JSON.stringify(input.subjectLabel),
        coverage_json: input.coverage === undefined ? null : JSON.stringify(input.coverage), created_at: now().toISOString(),
      };
      db.prepare(`INSERT INTO permission_grants (grant_id, scope_key, subject_key, capability, effect, origin, source, subject_label_json, coverage_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.grant_id, row.scope_key, row.subject_key, row.capability, row.effect, row.origin, row.source,
        row.subject_label_json, row.coverage_json, row.created_at);
      remember(row);
    }
    // Denying takes the allow away (a revocation, heard at once). An allow lifts an explicit deny only when it is the person's own act on
    // this item (a widening: nothing is told); any other allow is kept beside the deny, and the deny wins.
    if (opposite && (effect === "deny" || liftsDeny)) remove(db, opposite);
    return row;
  }
  /**
   * One transaction on the library. The index changes as rows are written, so a write that fails (and rolls back) leaves it read again from
   * the library on next use: an allow it added is never seen, a row it removed comes back. Revocations are told only after the commit.
   */
  const write = <T>(work: (db: DatabaseSync) => HomeDatabaseResult<T>): T => {
    const revoked: Row[] = [];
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
    emit(revoked);
    return result;
  };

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
  };

  async function recordGrant(caller: PermissionCaller, input: PermissionGrantInput): Promise<{ readonly grantId: string; readonly lifespan: GrantLifespan }> {
    requirePerson(caller);
    const lifespan: GrantLifespan = input.lifespan ?? "permanent", effect = input.effect ?? "allow";
    if (input.lifespan === "once") {
      if (effect === "deny") throw new ActionError("actions.input_invalid", "一次性的只有允许，拒绝要长期记下");
      // The type asks for the call, but the input is built at run time: a one-time grant no call is bound to could never be spent or dropped.
      if (typeof input.call_id !== "string" || input.call_id === "") throw new ActionError("actions.input_invalid", "仅本次的授权要绑定它答复的那一次调用");
      const grantId = randomUUID();
      onceGrants.set(grantId, { grantId, scopeKey: permissionScopeKey(input.scope), subjectKey: input.subjectKey, capability: input.capability, callId: input.call_id });
      return { grantId, lifespan };
    }
    const row = write(db => store(db, input, effect));
    return { grantId: row.grant_id, lifespan };
  }

  function copyGrantsFrom(caller: PermissionCaller, from: PluginUuid, to: PluginUuid, scope?: PermissionScope): number {
    requirePerson(caller);
    if (!isPluginUuid(from) || !isPluginUuid(to) || from === to) throw new ActionError("actions.input_invalid", "复制授权需要有效的插件标识");
    const scopeKey = scope && permissionScopeKey(scope);
    return write(db => {
      const source = pluginSubjectKey(from), target = pluginSubjectKey(to);
      let copied = 0;
      for (const row of [...byId.values()]) {
        if (row.subject_key !== source || (scopeKey !== undefined && row.scope_key !== scopeKey)) continue;
        const before = index.get(keyOf(row.scope_key, target, row.capability));
        // A copied allow must not become active if the successor's deny is later revoked.
        if (before?.[row.effect] || (row.effect === "allow" && before?.deny)) continue;
        if (row.effect === "allow" && index.get(keyOf(row.scope_key, source, row.capability))?.deny) continue;
        store(db, { scope: scopeOf(row.scope_key), subjectKey: target, capability: row.capability, origin: row.origin, effect: row.effect,
          ...(row.source === null ? {} : { source: row.source as PermissionGrantRecord["source"] & string }),
          ...(row.subject_label_json === null ? {} : { subjectLabel: JSON.parse(row.subject_label_json) }),
          ...(row.coverage_json === null ? {} : { coverage: JSON.parse(row.coverage_json) }) }, row.effect, false);
        copied += 1;
      }
      return copied;
    });
  }

  function setSpaceGrant(partitionId: string, capability: string, effect: "allow" | "deny" | undefined) {
    const scope: PermissionScope = { kind: "partition", partitionId }, subjectKey = spaceSubjectKey(partitionId);
    write(db => {
      if (effect) {
        store(db, { scope, subjectKey, capability, origin: "action_as_grant", source: "ui_toggle" }, effect);
        return;
      }
      const slot = index.get(keyOf(permissionScopeKey(scope), subjectKey, capability));
      if (slot?.allow) remove(db, slot.allow);
    });
  }

  const service: SpacePermissionService = {
    homeGrant(subjectKey, capability) {
      current();
      const slot = index.get(keyOf("home", subjectKey, capability)), row = slot?.deny ?? slot?.allow;
      return row && record(row);
    },
    spaceGrant(partitionId, capability) {
      current();
      const slot = index.get(keyOf(permissionScopeKey({ kind: "partition", partitionId }), spaceSubjectKey(partitionId), capability));
      return slot?.deny ? "deny" : slot?.allow ? "allow" : undefined;
    },
    sharedPartitions() {
      const id = PERSONAL_SPACE_PROJECT_ID, prefix = capabilities.spaceUse("");
      if (service.spaceGrant(id, capabilities.spaceCross) !== "allow") return [];
      const targets = new Set<string>();
      for (const row of byId.values()) {
        if (row.subject_key === spaceSubjectKey(id) && row.capability.startsWith(prefix) && service.spaceGrant(id, row.capability) === "allow") {
          targets.add(row.capability.slice(prefix.length));
        }
      }
      return [...targets];
    },
    check: (request) => {
      current();
      return evaluatePermission(request, options.host, lookup);
    },
    recordGrant,
    recordActionGrant: async (caller, input) => service.recordActionGrantNow(caller, input),
    recordActionGrantNow: (caller, input) => {
      requirePerson(caller);
      const row = write(db => store(db, { ...input, origin: "action_as_grant" }, "allow"));
      return { grantId: row.grant_id };
    },
    copyGrantsFrom: async (caller, from, to) => copyGrantsFrom(caller, from, to),
    copyGrantsFromNow: copyGrantsFrom,
    setDirectoryAccess: async (caller, partitionId, dirId, mode) => {
      requirePerson(caller);
      setSpaceGrant(partitionId, capabilities.dirWrite(dirId), mode === "read-write" ? "allow" : "deny");
    },
    setProjectTrustTier: async (caller, partitionId, tier) => {
      requirePerson(caller);
      setSpaceGrant(partitionId, capabilities.workspaceAuto, tier === "workspace-auto" ? "allow" : undefined);
    },
    patchToggle: async (caller, input) => {
      requirePerson(caller);
      if (input.enabled) {
        write(db => store(db, { scope: input.scope, subjectKey: input.subjectKey, capability: input.capability, origin: "action_as_grant", source: "ui_toggle" }, "allow"));
        return;
      }
      write(db => {
        const slot = index.get(keyOf(permissionScopeKey(input.scope), input.subjectKey, input.capability));
        // Turning local file or network access off is kept as an explicit deny, so a reinstall never turns it back on by itself.
        if (input.capability.startsWith("local:")) store(db, { scope: input.scope, subjectKey: input.subjectKey, capability: input.capability, origin: "explicit_grant", source: "ui_toggle" }, "deny");
        else if (slot?.allow) remove(db, slot.allow);
      });
    },
    revoke: async (caller, grantId) => service.revokeNow(caller, grantId),
    revokeNow: (caller, grantId) => {
      requirePerson(caller);
      const once = onceGrants.get(grantId);
      if (once) {
        onceGrants.delete(grantId);
        emit([{ scope_key: once.scopeKey, subject_key: once.subjectKey, capability: once.capability, grant_id: grantId }]);
        return;
      }
      write(db => {
        const row = byId.get(grantId);
        if (!row) return;
        if (row.effect === "allow" && (row.capability.startsWith("local:") || row.capability.startsWith("task:run:") || row.capability.startsWith("tool:connection-use:"))) {
          store(db, { scope: scopeOf(row.scope_key), subjectKey: row.subject_key, capability: row.capability, origin: "explicit_grant", source: "ui_toggle",
            ...(row.subject_label_json && { subjectLabel: JSON.parse(row.subject_label_json) }) }, "deny");
        } else remove(db, row);
      });
    },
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
    listGrants: async (query: PermissionGrantQuery, page?: PageRequest): Promise<Page<PermissionGrantRecord>> => withDb(db => {
      const where: string[] = [], values: string[] = [];
      const filter = (clause: string, ...bound: string[]) => {
        where.push(clause);
        values.push(...bound);
      };
      if (query.scopeKey !== undefined) filter("scope_key = ?", query.scopeKey);
      if (query.subjectKey !== undefined) filter("subject_key = ?", query.subjectKey);
      if (query.capabilityPrefix !== undefined) filter("substr(capability, 1, length(?)) = ?", query.capabilityPrefix, query.capabilityPrefix);
      if (query.effect !== undefined) filter("effect = ?", query.effect);
      if (page?.cursor) {
        const [at, id] = decodeCursor(page.cursor);
        filter("(created_at > ? OR (created_at = ? AND grant_id > ?))", at, at, id);
      }
      const size = page?.page_size;
      if (size !== undefined && !(Number.isInteger(size) && size >= 1)) throw new ActionError("actions.input_invalid", "每页条数要是正整数");
      const rows = db.prepare(`SELECT * FROM permission_grants${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, grant_id`
        + (size === undefined ? "" : ` LIMIT ${size + 1}`)).all(...values).map(rowOf);
      const more = size !== undefined && rows.length > size;
      const items = more ? rows.slice(0, -1) : rows;
      return { items: items.map(record), next_cursor: more ? encodeCursor(items.at(-1)!) : null };
    }),
  };
  return service;
}
