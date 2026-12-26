import { lstatSync } from "node:fs";
import { ActionError, defineErrorCodes, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type { CallPrincipal } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  ATTENTION_ENTRIES_TABLE, ATTENTION_ENTRY_COLUMNS, ATTENTION_SYNC_COLLECTION, PLUGIN_ATTENTION_WRITE_PERMISSION, attentionEntryKey, attentionEntryOfKey,
  type AttentionPage, type PluginAttentionDeclaration, type PluginAttentionEntryRecord, type PluginAttentionEntryReference,
  type PluginAttentionSubjectReference, type PluginInstanceRecord,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncBusinessDatabase, PluginSyncCollectionDefinition, PluginSyncCollectionOwner } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { pageSize, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { attentionErrors, isAttentionId, type AttentionOwnedEntry, type AttentionSurfaceEntry } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import {
  AttentionDispositions, effectiveAttention, ownedAttentionRows, type AttentionOwnerRows, type AttentionSqliteDatabase,
} from "./attention-dispositions.js";
import { readInstalledManifest, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { checkAttentionEntry, pageCursor, splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { onEventAppended, openHomeSqliteFile } from "@molis-ai/molis-work-storage";
import { assertPortableConfig, readReplicaExtras, writeReplicaExtras, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { homePermissionServiceNow, partitionPluginReachNow } from "./home-side.js";
import { assertOwnPartitionFile, partitionPluginScope } from "./partition-plugin-scope.js";
import { pluginInstallRecords, withInstallArchive } from "./plugin-install-records.js";

/**
 * That something a page shows as waiting on the person may have changed (specs/work-line WLN-27; user decision 2026-11-15): the
 * page's one subscription (`GET /api/events`) says so, and the page reads `GET /api/attention` once again. Nothing is
 * polled. `null` is a change that belongs to no one project (the Assistant's store, which holds personal and project works): every page hears it.
 */
type Listener = () => void;
const PROJECTS = new Map<string, Set<Listener>>(), HOME = new Set<Listener>();
const pending = new Set<string | null>();
const EACH = new Set<(projectId: string | null) => void>();
let scheduled = false;

const flush = () => {
  scheduled = false;
  const changed = [...pending]; pending.clear();
  const told = new Set<Listener>();
  const tell = (listeners: Iterable<Listener>) => { for (const listener of listeners) if (!told.has(listener)) { told.add(listener); try { listener(); } catch { /* one page's fault stays its own */ } } };
  for (const projectId of changed) {
    if (projectId === null) { for (const listeners of PROJECTS.values()) tell(listeners); }
    else tell(PROJECTS.get(projectId) ?? []);
    tell(HOME);
    for (const listener of EACH) try { listener(projectId); } catch { /* the same */ }
  }
};

/** Something under `projectId` (or under no one project, `null`) may have changed; said once per turn of the event loop, after the write's own commit. */
export function attentionChanged(projectId: string | null): void {
  pending.add(projectId);
  if (!scheduled) { scheduled = true; setImmediate(flush); }
}

/**
 * Hear the changes a page shows: a project page those of its project (and of no one project), the Home page (`projectId` null)
 * those of every project, since it lists the background tasks of every open one. The returned function stops it.
 */
export function onAttentionChange(projectId: string | null, listener: Listener): () => void {
  const listeners = projectId === null ? HOME : PROJECTS.get(projectId) ?? new Set<Listener>();
  if (projectId !== null) PROJECTS.set(projectId, listeners);
  listeners.add(listener);
  return () => { listeners.delete(listener); if (projectId !== null && !listeners.size && PROJECTS.get(projectId) === listeners) PROJECTS.delete(projectId); };
}

/**
 * Hear which project changed, once a turn for each (`null`: the Assistant's own store): for the Host's own looks that read only
 * where something changed (the Assistant's reports on tasks no conversation started), not for pages.
 */
export function onAttentionChangeOf(listener: (projectId: string | null) => void): () => void {
  EACH.add(listener);
  return () => { EACH.delete(listener); };
}

onEventAppended(projectId => attentionChanged(projectId));

/**
 * The partition's Attention, read from each owner (batch 113 item 20): every installation that declares `attention.subjects` and that the
 * Home's permission service lets write `attention:write` here now, its entries read from where its own rows are, each row checked again against what it declared, with the person's
 * handling (`attention_dispositions`) laid over it by revision. The one reader the plugins' `services.attention`, the Inbox and the
 * overview's "waiting on you" all go through; nothing is copied into a platform table.
 */

/** Where one owner's entries are: its own library in the partition. */
export type AttentionOwnerLibrary =
  | { readonly kind: "partition"; readonly path: string }
  | { readonly kind: "unavailable" };

export interface AttentionOwnerSource {
  readonly owner_plugin_uuid: string;
  readonly declaration: PluginAttentionDeclaration;
  readonly library: AttentionOwnerLibrary;
}

/** A stopped plugin's entries are still its own (they are read without starting it); one switched off, held or removed shows none. */
const HIDDEN_STATES: ReadonlySet<PluginInstanceRecord["state"]> = new Set(["disabled", "quarantined", "uninstalled"]);

/**
 * The owners of a partition's Attention, in `owner_plugin_uuid` order. `home` is the Home the partition is in; without one (a library
 * that is no Home's) only the shared-library owners are read. A plugin the Home's catalog has switched off in this partition is
 * left out; one the catalog does not list (an installed package) counts where it is installed.
 */
export function attentionOwnersOf(connection: PluginRuntimeDatabase, home: string | undefined, projectId: string): AttentionOwnerSource[] {
  const reach = home === undefined ? undefined : partitionPluginReachNow(home, projectId);
  const permitted = home === undefined ? undefined : attentionPermitNow(home, projectId);
  const candidates = pluginInstallRecords(connection).list().filter(record => !HIDDEN_STATES.has(record.state) && reach?.(record.plugin_id) !== false);
  if (!candidates.length) return [];
  const owners = new Map<string, AttentionOwnerSource>();
  let archive: PluginRuntimeDatabase | null;
  try {
    archive = withInstallArchive(connection, db => {
      for (const record of candidates) {
        const manifest = trustedManifestOf(db, record);
        const declaration = manifest?.attention;
        if (!manifest || !declaration?.subjects.length || owners.has(manifest.plugin_uuid) || permitted?.(manifest.plugin_uuid) === false) continue;
        const library = libraryOf(home, projectId, manifest.plugin_uuid, record.install_id, manifest.databases);
        if (library) owners.set(manifest.plugin_uuid, { owner_plugin_uuid: manifest.plugin_uuid, declaration, library });
      }
      return db;
    });
  } catch {
    for (const record of candidates) reportOnce("owner_unreadable", record.plugin_id, undefined);
    return [];
  }
  if (!archive) return [];
  return [...owners.values()].sort((left, right) => compareCodeUnits(left.owner_plugin_uuid, right.owner_plugin_uuid));
}

function attentionPermitNow(home: string, projectId: string): ((owner: string) => boolean) | undefined {
  const service = homePermissionServiceNow(home);
  if (!service) return undefined;
  return owner => {
    const principal: CallPrincipal = { kind: "plugin", plugin_uuid: owner };
    try {
      const decision = service.check({
        scope: { kind: "partition", partitionId: projectId }, subject: { kind: "plugin", pluginUuid: owner },
        caller: { principal, project_id: projectId }, capability: PLUGIN_ATTENTION_WRITE_PERMISSION, effect: "local_write",
      });
      return decision.verdict !== "deny" || decision.floorId !== "explicit_deny";
    } catch {
      reportOnce("owner_permission_unanswered", owner, undefined);
      return false;
    }
  };
}

function trustedManifestOf(archive: PluginRuntimeDatabase, record: PluginInstanceRecord) {
  try {
    return readInstalledManifest(archive, record);
  } catch {
    reportOnce("owner_unreadable", record.plugin_id, undefined);
    return null;
  }
}

function libraryOf(home: string | undefined, projectId: string, owner: string, installId: string,
  databases: { readonly partition?: unknown } | undefined): AttentionOwnerLibrary | null {
  if (databases?.partition === undefined || home === undefined) return null;
  try {
    const scope = partitionPluginScope(home, projectId, owner, installId);
    return { kind: "partition", path: assertOwnPartitionFile(home, projectId, scope.assertOwnPath(scope.libraryPath())) };
  } catch (error) {
    if (error instanceof ActionError) return { kind: "unavailable" };
    throw error;
  }
}

function withOwnerRows<T>(source: AttentionOwnerSource, read: (rows: AttentionOwnerRows) => T, empty: T): T | null {
  const library = source.library;
  if (library.kind === "unavailable") return null;
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(library.path);
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === "ENOENT" ? empty : null;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return null;
  let db: ReturnType<typeof openHomeSqliteFile>;
  try { db = openHomeSqliteFile(library.path, { readOnly: true }); } catch { return null; }
  try { return read(ownedAttentionRows(db)); } catch { return null; } finally { db.close(); }
}

const reported = new Set<string>();
const REPORTED_REMEMBERED = 4096;
function reportOnce(event: string, owner: string, entryId: unknown, fields: Record<string, unknown> = {}): void {
  const key = JSON.stringify([event, owner, entryId, fields]);
  if (reported.has(key)) return;
  if (reported.size >= REPORTED_REMEMBERED) reported.clear();
  reported.add(key);
  hostLog.warn("attention", event, undefined, { owner_plugin_uuid: owner, ...fields });
}

export const ATTENTION_DEFAULT_PAGE_SIZE = 100;

/** What a read needs of the partition's main database: the installations, the person's handling and the shared-library owners' entries. */
export type AttentionMainDatabase = Pick<AttentionSqliteDatabase, "prepare"> & PluginRuntimeDatabase;

export interface AttentionReader {
  readonly owners: readonly AttentionOwnerSource[];
  page(request: PageRequest | undefined, include?: (entry: PluginAttentionEntryRecord, owner: AttentionOwnerSource) => boolean): AttentionPage<PluginAttentionEntryRecord>;
  get(reference: PluginAttentionEntryReference): PluginAttentionEntryRecord;
  findForSubject(subject: PluginAttentionSubjectReference): PluginAttentionEntryRecord[];
  findActiveForSubject(subject: PluginAttentionSubjectReference): PluginAttentionEntryRecord | null;
  getWaiting(reference: PluginAttentionEntryReference): PluginAttentionEntryRecord;
  waiting(entry: PluginAttentionEntryRecord, owner: AttentionOwnerSource): boolean;
}

export function attentionReader(main: AttentionMainDatabase, home: string | undefined, projectId: string, readerId = "host", collection: readonly unknown[] = []): AttentionReader {
  const owners = attentionOwnersOf(main, home, projectId);
  const dispositions = new AttentionDispositions(main);
  const byUuid = new Map(owners.map(owner => [owner.owner_plugin_uuid, owner]));
  const recordOf = (owner: AttentionOwnerSource, row: unknown): PluginAttentionEntryRecord | null => {
    const checked = checkAttentionEntry(row, owner.declaration);
    if ("problem" in checked) {
      reportOnce("entry_dropped", owner.owner_plugin_uuid, (row as { entry_id?: unknown } | null)?.entry_id, { problem: checked.problem });
      return null;
    }
    const { record, drift } = effectiveAttention(projectId, owner.owner_plugin_uuid, checked.entry,
      dispositions.get(projectId, owner.owner_plugin_uuid, checked.entry.entry_id));
    if (drift) reportOnce("content_changed_without_revision", owner.owner_plugin_uuid, checked.entry.entry_id, { revision: checked.entry.revision });
    const subject = owner.declaration.subjects.find(candidate => candidate.type === record.subject_type);
    const asks = subject?.reasons.find(reason => reason.id === record.reason)?.attention;
    return { ...record, ...(subject?.object_kind ? { object_kind: subject.object_kind } : {}), ...(asks ? { asks } : {}) };
  };
  const ownerOf = (uuid: string) => {
    const owner = byUuid.get(uuid);
    if (!owner) throw attentionErrors.entry_not_found("Attention entry not found", { key: "common.error.attention-entry-missing" });
    return owner;
  };
  const records = (owner: AttentionOwnerSource, read: (rows: AttentionOwnerRows) => unknown[]): PluginAttentionEntryRecord[] => {
    const rows = withOwnerRows(owner, read, []);
    if (rows === null) throw new ActionError("actions.service_unavailable", "Plugin attention reader unavailable", { text_key: "workbench.attention.error.entry-unavailable" });
    return rows.flatMap(row => recordOf(owner, row) ?? []);
  };
  const waiting = (entry: PluginAttentionEntryRecord, owner: AttentionOwnerSource) => owner.declaration.waiting?.includes(entry.subject_type) === true;
  const reader: AttentionReader = {
    owners,
    waiting,
    page(request, include = () => true) {
      const size = pageSize(request?.page_size, ATTENTION_DEFAULT_PAGE_SIZE);
      const cursor = pageCursor(["text", "text"], readerId, ["attention", home, projectId, ...collection]);
      const start = cursor.decode(request?.cursor);
      const items: PluginAttentionEntryRecord[] = [], unavailable: string[] = [];
      let lastKey: readonly [string, string] | null = null;
      let hasMore = false;
      for (const owner of owners) {
        if (start && compareCodeUnits(owner.owner_plugin_uuid, start[0]) < 0) continue;
        let after = start && owner.owner_plugin_uuid === start[0] ? start[1] : null;
        const status = withOwnerRows(owner, rows => {
          for (;;) {
            const batch = rows.page(after, size + 1);
            for (const row of batch) {
              const id = String(row.entry_id);
              after = id;
              const record = recordOf(owner, row);
              if (!record || !include(record, owner)) continue;
              if (items.length === size) return "more" as const;
              items.push(record);
              lastKey = [owner.owner_plugin_uuid, id];
            }
            if (batch.length < size + 1) return "done" as const;
          }
        }, "done" as const);
        if (status === null) unavailable.push(owner.owner_plugin_uuid);
        else if (status === "more") {
          hasMore = true;
          break;
        }
      }
      return {
        items,
        next_cursor: hasMore && lastKey ? cursor.encode(lastKey[0], lastKey[1]) : null,
        ...unavailable.length ? { unavailable } : {},
      };
    },
    get(reference) {
      const owner = ownerOf(reference.owner_plugin_uuid);
      const [found] = records(owner, rows => [rows.entry(reference.entry_id)].filter(row => row !== undefined));
      if (!found) throw attentionErrors.entry_not_found("Attention entry not found", { key: "common.error.attention-entry-missing" });
      return found;
    },
    findForSubject(subject) {
      const owner = byUuid.get(subject.owner_plugin_uuid);
      return owner ? records(owner, rows => rows.subject(subject.subject_type, subject.subject_id)) : [];
    },
    findActiveForSubject(subject) {
      const active = reader.findForSubject(subject).filter(entry => entry.status === "open" || entry.status === "in_progress");
      return active.sort((left, right) => compareCodeUnits(right.updated_at, left.updated_at) || compareCodeUnits(left.entry_id, right.entry_id))[0] ?? null;
    },
    getWaiting(reference) {
      const owner = ownerOf(reference.owner_plugin_uuid);
      const found = reader.get(reference);
      if (!waiting(found, owner)) throw attentionErrors.entry_not_found("Attention entry not found", { key: "common.error.attention-entry-missing" });
      return found;
    },
  };
  return reader;
}

const active = (entry: PluginAttentionEntryRecord) => entry.status === "open" || entry.status === "in_progress";

/**
 * What else is the same content as a subject: the object an Inbox entry stands as, and every entry that stands as that object. An entry stands
 * as its object when its owner declares it under the object's own kind (a message) and it carries no words of its own; one declared under a name
 * of its own (a decision a goal waits for) speaks of its object and is not it.
 */
export function sameAttentionContent(main: AttentionMainDatabase, home: string, projectId: string): (subject: ActionSubject) => (other: ActionSubject) => boolean {
  const reader = attentionReader(main, home, projectId);
  const standsAs = (entry: PluginAttentionEntryRecord) => (entry.object_kind ?? entry.subject_type) === entry.subject_type
    && !(typeof entry.detail?.title === "string" && entry.detail.title.trim());
  const objectOf = (subject: ActionSubject): ActionSubject | undefined => {
    const named = attentionEntryOfKey(subject.id);
    if (!named) return subject;
    if (!reader.owners.some(owner => owner.owner_plugin_uuid === named.owner_plugin_uuid)) return undefined;
    try { const entry = reader.get(named); return standsAs(entry) ? { kind: entry.subject_type, id: entry.subject_id } : undefined; }
    catch (error) { if (error instanceof ActionError) return undefined; throw error; }
  };
  return subject => {
    const object = objectOf(subject);
    if (!object) return () => false;
    const keys = new Set(reader.owners.filter(({ declaration }) => declaration.subjects.some(({ type, object_kind }) => type === object.kind && (object_kind ?? type) === type))
      .flatMap(({ owner_plugin_uuid }) => reader.findForSubject({ owner_plugin_uuid, subject_type: object.kind, subject_id: object.id })).filter(standsAs).map(attentionEntryKey));
    return other => keys.has(other.id) || keys.size > 0 && other.kind === object.kind && other.id === object.id;
  };
}

export function attentionOverviewNotificationRows(main: AttentionMainDatabase, home: string, projectId: string, request: { cursor?: string | null }) {
  const page = attentionReader(main, home, projectId).page(request, active);
  if (page.unavailable?.length) return null;
  return { next_cursor: page.next_cursor, items: page.items.map(entry => ({
    kind: "notification", row_id: attentionEntryKey(entry), title: entry.reason, level: "info", source: entry.owner_plugin_uuid,
    occurred_at: entry.updated_at, updated_at: entry.updated_at, open_surface: entry.owner_plugin_uuid, open_id: entry.subject_id,
  })) };
}

export function attentionSurfaceEntries(main: AttentionMainDatabase, home: string | undefined, projectId: string,
  selected?: Pick<AttentionSurfaceEntry, "owner_plugin_id" | "subject">): AttentionSurfaceEntry[] {
  const reader = attentionReader(main, home, projectId);
  const byUuid = new Map(reader.owners.map(owner => [owner.owner_plugin_uuid, owner]));
  const subjectOf = (owner: AttentionOwnerSource | undefined, type: string) => owner?.declaration.subjects.find(subject => subject.type === type);
  let entries: PluginAttentionEntryRecord[] = [];
  if (selected) {
    const owner = byUuid.get(selected.owner_plugin_id);
    const type = owner?.declaration.subjects.find(subject => subject.object_kind === selected.subject.kind)?.type;
    if (!type) return [];
    try {
      entries = reader.findForSubject({ owner_plugin_uuid: selected.owner_plugin_id, subject_type: type, subject_id: selected.subject.id }).filter(active);
    } catch (error) {
      if (error instanceof ActionError) return [];
      throw error;
    }
  } else {
    let cursor: string | undefined;
    do {
      const page = reader.page({ cursor }, active);
      entries.push(...page.items);
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
  }
  return entries
    .sort((left, right) => compareCodeUnits(right.created_at, left.created_at) || compareCodeUnits(left.entry_id, right.entry_id))
    .flatMap(entry => {
      const subject = subjectOf(byUuid.get(entry.owner_plugin_uuid), entry.subject_type);
      if (!subject) return [];
      const category = subject.reasons.find(reason => reason.id === entry.reason)?.attention;
      return [{ owner_plugin_id: entry.owner_plugin_uuid, subject: { kind: subject.object_kind, id: entry.subject_id }, reason: entry.reason,
        ...(category ? { attention: category } : {}), revision: entry.revision, entered_at: entry.created_at }];
    });
}

// ---- Attention sync collection & replica extras ----

const syncErrors = defineErrorCodes("host", { attention_sync_invalid: "invalid", attention_sync_scope: "forbidden" });
const COLUMNS = ATTENTION_ENTRY_COLUMNS;

type Extras = { incarnation: unknown; envelope: Record<string, unknown>; entry: Record<string, unknown> };

export function withAttentionExtras(db: ReplicaDatabase, owner: PluginSyncCollectionOwner): PluginSyncCollectionOwner {
  return {
    ...owner,
    read(key) {
      const value = owner.read(key) as { entry: Record<string, unknown> } | null;
      if (!value) return null;
      const extras = readReplicaExtras(db, key) as Extras | undefined;
      if (!extras || extras.incarnation !== value.entry.incarnation) return value;
      return { ...extras.envelope, ...value, entry: { ...extras.entry, ...value.entry } };
    },
    apply(key, value) {
      let extras: Extras | undefined;
      if (value !== null) {
        const { fields, rest: envelope } = splitFields(value, ["format", "spaceId", "entry"], invalidSync);
        const { fields: row, rest: entry } = splitFields(fields.entry, COLUMNS, invalidSync);
        if (Object.keys(envelope).length || Object.keys(entry).length) {
          extras = { incarnation: row.incarnation, envelope, entry };
          assertPortableConfig(extras);
        }
      }
      owner.apply(key, value);
      writeReplicaExtras(db, key, extras);
    },
  };
}

/** Platform-owned projection of the manifest's attention subjects, scoped to their verified partition library. */
export function attentionCollection(projectId: string, declaration: PluginAttentionDeclaration): PluginSyncCollectionDefinition {
  return {
    statusScope: "library",
    tracking: ATTENTION_SYNC_COLLECTION.tracking!,
    create(db, context) {
      const decode = (key: string): string => {
        let parts: unknown;
        try { parts = JSON.parse(key); } catch { return invalidSync(); }
        if (!Array.isArray(parts) || parts.length !== 3 || typeof parts[0] !== "string" || parts[1] !== "attention" || !isAttentionId(parts[2])) invalidSync();
        if (parts[0] !== projectId) throw syncErrors.attention_sync_scope("Attention sync identity mismatch", { key: "common.error.forbidden" });
        return parts[2] as string;
      };
      const row = (entryId: string) => db.prepare(`SELECT ${COLUMNS.join(", ")} FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`).get(entryId);
      return {
        authorizeKey(key) { decode(key); context.authorize(); context.project(projectId); },
        belongsToProject: (key, target) => { decode(key); return target === projectId; },
        canUpload: key => { decode(key); return context.canUploadProject(projectId) !== false; },
        read(key) {
          const id = decode(key), entry = row(id);
          if (!entry) return null;
          const value = { format: 1, spaceId: context.spaceId, entry };
          wire(value, id, context.spaceId, declaration);
          return value;
        },
        apply(key, value) {
          const entryId = decode(key);
          if (value === null) { db.prepare(`DELETE FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`).run(entryId); return; }
          const entry = wire(value, entryId, context.spaceId, declaration);
          const twin = db.prepare(`SELECT entry_id FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = ? AND subject_id = ? AND reason = ? AND entry_id <> ?`)
            .get(entry.subject_type, entry.subject_id, entry.reason, entryId) as { entry_id: string } | undefined;
          if (twin && twin.entry_id < entryId) return;
          if (twin) db.prepare(`DELETE FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`).run(twin.entry_id);
          const local = row(entryId) as Record<string, unknown> | undefined;
          const written = { ...entry, detail_json: JSON.stringify(entry.detail) } as Record<string, unknown>;
          const same = local !== undefined && COLUMNS.every(column => column === "revision" || local[column] === written[column]);
          upsert(db, entry, local === undefined ? entry.revision : Math.max(entry.revision, Number(local.revision) + (same ? 0 : 1)));
        },
      };
    },
  };
}

function wire(value: unknown, entryId: string, spaceId: string, declaration: PluginAttentionDeclaration): AttentionOwnedEntry {
  if (!isPlainRecord(value) || !isPlainRecord(value.entry)) invalidSync();
  if (value.spaceId !== spaceId) throw syncErrors.attention_sync_scope("Attention sync space mismatch", { key: "common.error.forbidden" });
  const entry = value.entry;
  const checked = checkAttentionEntry(Object.fromEntries(COLUMNS.filter(column => Object.hasOwn(entry, column)).map(column => [column, entry[column]])), declaration);
  if ("problem" in checked || checked.entry.entry_id !== entryId) invalidSync();
  return checked.entry;
}

function upsert(db: PluginSyncBusinessDatabase, entry: AttentionOwnedEntry, revision: number): void {
  if (!Number.isSafeInteger(revision)) invalidSync();
  const written: Record<string, unknown> = { ...entry, detail_json: JSON.stringify(entry.detail), revision };
  db.prepare(`INSERT INTO ${ATTENTION_ENTRIES_TABLE} (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})
    ON CONFLICT (entry_id) DO UPDATE SET ${COLUMNS.filter(column => column !== "entry_id").map(column => `${column} = excluded.${column}`).join(", ")}`)
    .run(...COLUMNS.map(column => written[column] as string | number | null));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function invalidSync(): never {
  throw syncErrors.attention_sync_invalid("Invalid attention sync data", { key: "common.error.invalid" });
}
