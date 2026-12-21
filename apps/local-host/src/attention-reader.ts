import { pageSize } from "@molis-ai/molis-work-contracts/platform/refresh";
import { lstatSync } from "node:fs";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  PLUGIN_ATTENTION_WRITE_PERMISSION, attentionEntryKey,
  type AttentionPage, type PluginAttentionDeclaration, type PluginAttentionEntryRecord, type PluginAttentionEntryReference,
  type PluginAttentionSubjectReference, type PluginInstanceRecord,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { attentionErrors, type AttentionSurfaceEntry } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { CallPrincipal } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  AttentionDispositions, effectiveAttention, ownedAttentionRows, type AttentionOwnerRows, type AttentionSqliteDatabase,
} from "@molis-ai/molis-work-module-attention-resumption";
import { pageCursor, checkAttentionEntry } from "@molis-ai/molis-work-plugin-sdk";
import { openHomeSqliteFile } from "@molis-ai/molis-work-storage";
import { readInstalledManifest, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { homePermissionServiceNow, partitionPluginReachNow } from "./home-side.js";
import { partitionPluginScope } from "./partition-plugin-scope.js";
import { assertOwnPartitionFile } from "./partition-plugin-scope.js";
import { pluginInstallRecords, withInstallArchive } from "./plugin-install-records.js";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";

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

/**
 * Whether the person has refused the owner `attention:write` here, as the Home's one permission service holds it (an explicit deny on
 * `plugin:<uuid>`; C-09). Who is an owner is its Manifest's `attention` block, and the installation's own grant list is not asked a second
 * time. Switched off, held or removed comes from the installation's state above (`HIDDEN_STATES`), not from the service's "enabled":
 * that answers whether a supervisor runs the plugin in this process, and reading entries never starts one. Undefined where no Host
 * serves the Home in this process: every declaring installation is then an owner, as with the catalog's reach.
 */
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

/** The Manifest the installation was started with; one whose archived build cannot be read declares nothing here, and the other owners are still read. */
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
  // A partition library is located by its owner's UUID alone (`libraries/<plugin_uuid>.db`).
  if (databases?.partition === undefined) return null;
  if (home === undefined) return null;
  try {
    // The partition layout's path, through the same link checks the instance opens it with: never the plugin's word.
    const scope = partitionPluginScope(home, projectId, owner, installId);
    return { kind: "partition", path: assertOwnPartitionFile(home, projectId, scope.assertOwnPath(scope.libraryPath())) };
  } catch (error) {
    if (error instanceof ActionError) return { kind: "unavailable" };
    throw error;
  }
}

/** Reads one owner's library: its rows, or `null` when this time it could not be read (a link, not a file, damaged). Closed after the read. */
function withOwnerRows<T>(source: AttentionOwnerSource, read: (rows: AttentionOwnerRows) => T, empty: T): T | null {
  const library = source.library;
  if (library.kind === "unavailable") return null;
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(library.path);
  } catch (error) {
    // A library not written yet holds nothing.
    return (error as NodeJS.ErrnoException | null)?.code === "ENOENT" ? empty : null;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return null;
  let db: ReturnType<typeof openHomeSqliteFile>;
  try { db = openHomeSqliteFile(library.path, { readOnly: true }); } catch { return null; }
  try { return read(ownedAttentionRows(db)); } catch { return null; } finally { db.close(); }
}

/** Reported once per owner, entry and problem while the process runs: the owner's row is left out of every read, and never its content. */
/** What has been reported, so a row read again is not reported again; forgotten in one go once it is large (a memory bound, not a quiet drop: the next read reports again). */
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
  /** The owners this read covers, in order. */
  readonly owners: readonly AttentionOwnerSource[];
  page(request: PageRequest | undefined, include?: (entry: PluginAttentionEntryRecord, owner: AttentionOwnerSource) => boolean): AttentionPage<PluginAttentionEntryRecord>;
  get(reference: PluginAttentionEntryReference): PluginAttentionEntryRecord;
  findForSubject(subject: PluginAttentionSubjectReference): PluginAttentionEntryRecord[];
  findActiveForSubject(subject: PluginAttentionSubjectReference): PluginAttentionEntryRecord | null;
  /** An entry of a kind its owner declared waiting; any other entry is not found. */
  getWaiting(reference: PluginAttentionEntryReference): PluginAttentionEntryRecord;
  /** Whether a read entry is of a kind its owner declared as the person's Inbox (`attention.waiting`). */
  waiting(entry: PluginAttentionEntryRecord, owner: AttentionOwnerSource): boolean;
}

/**
 * The merged read over one partition. `main` is the partition's main database: the person's handling is there, and so are the
 * shared-library owners' entries (that part goes with the Goals-move PR, batch 113 item 20).
 */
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
    return subject?.object_kind ? { ...record, object_kind: subject.object_kind } : record;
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

/**
 * The partition's "waiting on you" rows for the overview (R13): every entry in effect open or in progress, as `notification` rows, read
 * from the partition's main database opened read-only (`null` while an owner could not be read, so the library stays dirty).
 */
export function attentionOverviewNotificationRows(main: AttentionMainDatabase, home: string, projectId: string, request: { cursor?: string | null }) {
  const page = attentionReader(main, home, projectId).page(request, entry => entry.status === "open" || entry.status === "in_progress");
  if (page.unavailable?.length) return null;
  return { next_cursor: page.next_cursor, items: page.items.map(entry => ({
    kind: "notification", row_id: attentionEntryKey(entry), title: entry.reason, level: "info", source: entry.owner_plugin_uuid,
    occurred_at: entry.updated_at, updated_at: entry.updated_at, open_surface: entry.owner_plugin_uuid, open_id: entry.subject_id,
  })) };
}

const active = (entry: PluginAttentionEntryRecord) => entry.status === "open" || entry.status === "in_progress";

/**
 * The partition's active entries for composition (the "waiting on you" slot), newest first, each with the object kind and the category
 * its owner declared; `selected` reads one owner's entries for one object again (a position check before a write). An owner that could not
 * be read this time is left out of this read.
 */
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
