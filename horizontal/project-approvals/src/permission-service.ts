import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  capability as capabilities, permissionScopeKey,
  type GrantLifespan, type PermissionCheckRequest, type PermissionDecision, type PermissionGrantInput, type PermissionGrantQuery,
  type PermissionGrantRecord, type PermissionRevokedEvent, type PermissionScope, type PermissionScopeKey, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey, type PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { evaluatePermission, spaceSubjectKey, type GrantLookup, type GrantView, type PermissionCallFacts, type PermissionFloors } from "./permission-evaluate.js";

/** How the service reaches its library: `work` runs synchronously on the store's held connection. */
export type PermissionDatabase = <T>(work: (db: DatabaseSync) => T) => T;

export interface PermissionServiceOptions {
  readonly database: PermissionDatabase;
  readonly floors: PermissionFloors;
  /**
   * Tells the service its library file may have been replaced (a Home restore releases the Home's connections first); the in-memory
   * index is read again on next use. `check` itself never touches the disk.
   */
  readonly invalidations?: (stale: () => void) => () => void;
  readonly now?: () => Date;
}

/** The surface beyond the contract this package gives its Host until the contract carries it (requests sent to the contract desk). */
export interface PermissionService extends UnifiedPermissionService {
  check(request: PermissionCheckRequest, facts?: PermissionCallFacts): PermissionDecision;
  /** A one-time grant (`lifespan: "once"`) needs the call it answers (`callId`): it is spent by that call or dropped when the call ends. */
  recordGrant(input: PermissionGrantInput & { readonly callId?: string }): Promise<{ readonly grantId: string; readonly lifespan: GrantLifespan }>;
  /** The call ended (succeeded, failed or cancelled): its unspent one-time grants are dropped. */
  endCall(callId: string): void;
  /** A grant the person's own natural act is (picking a folder, installing, turning a switch on): lasting, and only from the person (C-05). */
  recordActionGrant(facts: PermissionCallFacts, input: Omit<PermissionGrantInput, "origin" | "lifespan">): Promise<{ readonly grantId: string }>;
  /** Aborts the moment the person revokes a grant matching `filter` (C-09); widening, restarting and reinstalling never abort it. */
  revocationSignal(filter: Partial<Omit<PermissionRevokedEvent, "grantId">>, done?: AbortSignal): AbortSignal;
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

/** Subjects whose key is shared by every instance of the kind: a lasting grant on them would reach past the one that asked (C-11). */
function unboundSubject(subjectKey: string): boolean {
  return subjectKey === "system:unbound" || subjectKey === "subagent" || subjectKey === "scheduled_task" || subjectKey === "workflow";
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
export function createPermissionService(options: PermissionServiceOptions): PermissionService {
  const now = options.now ?? (() => new Date());
  const listeners = new Set<(event: PermissionRevokedEvent) => void>();
  const onceGrants = new Map<string, OnceGrant>();
  let index = new Map<string, Slot>(), byId = new Map<string, Row>(), loaded = false;
  options.invalidations?.(() => { loaded = false; });

  const withDb = <T>(work: (db: DatabaseSync) => T): T => options.database(db => {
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
  function emit(row: Pick<Row, "scope_key" | "subject_key" | "capability" | "grant_id">) {
    const event: PermissionRevokedEvent = { scopeKey: row.scope_key as PermissionScopeKey, subjectKey: row.subject_key, capability: row.capability, grantId: row.grant_id };
    for (const listener of [...listeners]) listener(event);
  }
  /** Deletes a stored row; an allow going away is a revocation and is heard at once. */
  function remove(db: DatabaseSync, row: Row) {
    db.prepare("DELETE FROM permission_grants WHERE grant_id = ?").run(row.grant_id);
    forget(row);
    if (row.effect === "allow") emit(row);
  }
  function store(db: DatabaseSync, input: PermissionGrantInput, effect: "allow" | "deny", liftsDeny = PERSON_SOURCES.has(input.source ?? "")): Row {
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
  const transaction = <T>(db: DatabaseSync, work: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const write = <T>(work: (db: DatabaseSync) => T): T => withDb(db => transaction(db, () => work(db)));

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

  function recordGrant(input: PermissionGrantInput & { readonly callId?: string }) {
    const lifespan: GrantLifespan = input.lifespan ?? "permanent", effect = input.effect ?? "allow";
    if (lifespan === "once") {
      if (effect === "deny") return Promise.reject(new ActionError("actions.input_invalid", "一次性的只有允许，拒绝要长期记下"));
      if (!input.callId) return Promise.reject(new ActionError("actions.input_invalid", "仅本次的授权要绑定它答复的那一次调用"));
      const grantId = randomUUID();
      onceGrants.set(grantId, { grantId, scopeKey: permissionScopeKey(input.scope), subjectKey: input.subjectKey, capability: input.capability, callId: input.callId });
      return Promise.resolve({ grantId, lifespan });
    }
    // The runtime's own identity, and a kind whose key is shared by all its instances, holds no lasting grant (C-11).
    if (effect === "allow" && unboundSubject(input.subjectKey)) {
      return Promise.reject(forbidden("C-11", `${input.subjectKey} 不能持有长期授权，只能放行这一次`));
    }
    const row = write(db => store(db, input, effect));
    return Promise.resolve({ grantId: row.grant_id, lifespan });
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

  const service: PermissionService = {
    check: (request, facts = {}) => {
      current();
      return evaluatePermission(request, facts, lookup, options.floors);
    },
    endCall: (callId) => { for (const [grantId, once] of onceGrants) if (once.callId === callId) onceGrants.delete(grantId); },
    recordGrant,
    recordActionGrant: (facts, input) => {
      if (!facts.directHuman) return Promise.reject(forbidden("C-05", "只有本人直接操作才算行为即授权"));
      return recordGrant({ ...input, origin: "action_as_grant", lifespan: "permanent" }).then(({ grantId }) => ({ grantId }));
    },
    copyGrantsFrom: (from: PluginUuid, to: PluginUuid) => Promise.resolve(write(db => {
      // A copied allow never lifts a deny the successor already carries.
      const source = pluginSubjectKey(from), target = pluginSubjectKey(to);
      let copied = 0;
      for (const row of [...byId.values()].filter(row => row.subject_key === source)) {
        const before = index.get(keyOf(row.scope_key, target, row.capability))?.[row.effect];
        store(db, { scope: scopeOf(row.scope_key), subjectKey: target, capability: row.capability, origin: row.origin, effect: row.effect,
          ...(row.source === null ? {} : { source: row.source as PermissionGrantRecord["source"] & string }),
          ...(row.subject_label_json === null ? {} : { subjectLabel: JSON.parse(row.subject_label_json) }),
          ...(row.coverage_json === null ? {} : { coverage: JSON.parse(row.coverage_json) }) }, row.effect, false);
        if (!before) copied += 1;
      }
      return copied;
    })),
    setDirectoryAccess: (partitionId, dirId, mode) => {
      setSpaceGrant(partitionId, capabilities.dirWrite(dirId), mode === "read-write" ? "allow" : "deny");
      return Promise.resolve();
    },
    setProjectTrustTier: (partitionId, tier) => {
      setSpaceGrant(partitionId, capabilities.workspaceAuto, tier === "workspace-auto" ? "allow" : undefined);
      return Promise.resolve();
    },
    patchToggle: async (input) => {
      if (input.enabled) {
        await recordGrant({ scope: input.scope, subjectKey: input.subjectKey, capability: input.capability, origin: "action_as_grant", source: "ui_toggle" });
        return;
      }
      write(db => {
        const slot = index.get(keyOf(permissionScopeKey(input.scope), input.subjectKey, input.capability));
        // Turning local file or network access off is kept as an explicit deny, so a reinstall never turns it back on by itself.
        if (input.capability.startsWith("local:")) store(db, { scope: input.scope, subjectKey: input.subjectKey, capability: input.capability, origin: "explicit_grant", source: "ui_toggle" }, "deny");
        else if (slot?.allow) remove(db, slot.allow);
      });
    },
    revoke: (grantId) => {
      const once = onceGrants.get(grantId);
      if (once) {
        onceGrants.delete(grantId);
        emit({ scope_key: once.scopeKey, subject_key: once.subjectKey, capability: once.capability, grant_id: grantId });
        return Promise.resolve();
      }
      write(db => {
        const row = byId.get(grantId);
        if (!row) return;
        if (row.effect === "allow" && row.capability.startsWith("local:")) {
          store(db, { scope: scopeOf(row.scope_key), subjectKey: row.subject_key, capability: row.capability, origin: "explicit_grant", source: "ui_toggle" }, "deny");
        } else remove(db, row);
      });
      return Promise.resolve();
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
          && (filter.capability === undefined || filter.capability === event.capability)) {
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
