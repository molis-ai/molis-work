import { lstatSync } from "node:fs";
import { ActionError, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import {
  attentionEntryKey, attentionEntryOfKey,
  type AttentionPage, type PluginAttentionDeclaration, type PluginAttentionEntryRecord, type PluginAttentionEntryReference,
  type PluginAttentionSubjectReference,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { pageSize, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { assertAttentionTransition, attentionErrors, type AttentionStatus, type AttentionSurfaceEntry } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { checkAttentionEntry, pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { openHomeSqliteFile } from "@molis-ai/molis-work-storage";
import { attentionChanged } from "./changes.js";
import {
  attentionContentDigest, AttentionDispositions, effectiveAttention, ownedAttentionRows, type AttentionOwnerRows, type AttentionSqliteDatabase,
} from "./dispositions.js";

/**
 * The partition's Attention, read from each owner (batch 113 item 20): the owners the Host names, their entries read from where their own
 * rows are, each row checked again against what its owner declared, with the person's handling (`attention_dispositions`) laid over it by revision. The one reader the plugins' `services.attention`, the Inbox and the
 * overview's "waiting on you" all go through; nothing is copied into a platform table.
 */

/** Where one owner's entries are: its own library in the partition. */
export type AttentionOwnerLibrary =
  | { readonly kind: "partition"; readonly path: string }
  | { readonly kind: "unavailable" };

/** One plugin that keeps entries in the partition, as the Host found it: which one, what it declared, and its library. */
export interface AttentionOwnerSource {
  readonly owner_plugin_uuid: string;
  readonly declaration: PluginAttentionDeclaration;
  readonly library: AttentionOwnerLibrary;
}

/** One partition as the reader takes it: its main database, which holds the person's handling, and who keeps entries there now. */
export interface AttentionPartition {
  readonly db: Pick<AttentionSqliteDatabase, "prepare">;
  /** The Home the partition is in; a library that is no Home's has none. A page's cursor holds only for the Home it was given in. */
  readonly home: string | undefined;
  readonly project_id: string;
  /** In `owner_plugin_uuid` order: pages follow it. */
  readonly owners: readonly AttentionOwnerSource[];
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
/** Logs what is wrong with an owner's entries, without their content, once for each problem. */
export function reportAttentionOnce(event: string, owner: string, entryId: unknown, fields: Record<string, unknown> = {}): void {
  const key = JSON.stringify([event, owner, entryId, fields]);
  if (reported.has(key)) return;
  if (reported.size >= REPORTED_REMEMBERED) reported.clear();
  reported.add(key);
  hostLog.warn("attention", event, undefined, { owner_plugin_uuid: owner, ...fields });
}

const ATTENTION_DEFAULT_PAGE_SIZE = 100;


export interface AttentionReader {
  readonly owners: readonly AttentionOwnerSource[];
  page(request: PageRequest | undefined, include?: (entry: PluginAttentionEntryRecord, owner: AttentionOwnerSource) => boolean): AttentionPage<PluginAttentionEntryRecord>;
  get(reference: PluginAttentionEntryReference): PluginAttentionEntryRecord;
  findForSubject(subject: PluginAttentionSubjectReference): PluginAttentionEntryRecord[];
  findActiveForSubject(subject: PluginAttentionSubjectReference): PluginAttentionEntryRecord | null;
  getWaiting(reference: PluginAttentionEntryReference): PluginAttentionEntryRecord;
  waiting(entry: PluginAttentionEntryRecord, owner: AttentionOwnerSource): boolean;
}

export function attentionReader({ db, home, project_id: projectId, owners }: AttentionPartition, readerId = "host", collection: readonly unknown[] = []): AttentionReader {
  const dispositions = new AttentionDispositions(db);
  const byUuid = new Map(owners.map(owner => [owner.owner_plugin_uuid, owner]));
  const recordOf = (owner: AttentionOwnerSource, row: unknown): PluginAttentionEntryRecord | null => {
    const checked = checkAttentionEntry(row, owner.declaration);
    if ("problem" in checked) {
      reportAttentionOnce("entry_dropped", owner.owner_plugin_uuid, (row as { entry_id?: unknown } | null)?.entry_id, { problem: checked.problem });
      return null;
    }
    const { record, drift } = effectiveAttention(projectId, owner.owner_plugin_uuid, checked.entry,
      dispositions.get(projectId, owner.owner_plugin_uuid, checked.entry.entry_id));
    if (drift) reportAttentionOnce("content_changed_without_revision", owner.owner_plugin_uuid, checked.entry.entry_id, { revision: checked.entry.revision });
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
      const active = reader.findForSubject(subject).filter(isActiveAttention);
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

export const isActiveAttention = (entry: PluginAttentionEntryRecord) => entry.status === "open" || entry.status === "in_progress";

/**
 * What else is the same content as a subject: the object an Inbox entry stands as, and every entry that stands as that object. An entry stands
 * as its object when its owner declares it under the object's own kind (a message) and it carries no words of its own; one declared under a name
 * of its own (a decision a goal waits for) speaks of its object and is not it.
 */
export function sameAttentionContent(partition: AttentionPartition): (subject: ActionSubject) => (other: ActionSubject) => boolean {
  const reader = attentionReader(partition);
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

/** What waits on the person as the overview's rows; `null` when an owner could not be read, so the overview asks again. */
export function attentionOverviewNotificationRows(partition: AttentionPartition, request: { cursor?: string | null }) {
  const page = attentionReader(partition).page(request, isActiveAttention);
  if (page.unavailable?.length) return null;
  return { next_cursor: page.next_cursor, items: page.items.map(entry => ({
    kind: "notification", row_id: attentionEntryKey(entry), title: entry.reason, level: "info", source: entry.owner_plugin_uuid,
    occurred_at: entry.updated_at, updated_at: entry.updated_at, open_surface: entry.owner_plugin_uuid, open_id: entry.subject_id,
  })) };
}

export function attentionSurfaceEntries(partition: AttentionPartition,
  selected?: Pick<AttentionSurfaceEntry, "owner_plugin_id" | "subject">, onIncomplete?: () => void): AttentionSurfaceEntry[] {
  const reader = attentionReader(partition);
  const byUuid = new Map(reader.owners.map(owner => [owner.owner_plugin_uuid, owner]));
  const subjectOf = (owner: AttentionOwnerSource | undefined, type: string) => owner?.declaration.subjects.find(subject => subject.type === type);
  let entries: PluginAttentionEntryRecord[] = [];
  if (selected) {
    const owner = byUuid.get(selected.owner_plugin_id);
    const type = owner?.declaration.subjects.find(subject => subject.object_kind === selected.subject.kind)?.type;
    if (!type) return [];
    try {
      entries = reader.findForSubject({ owner_plugin_uuid: selected.owner_plugin_id, subject_type: type, subject_id: selected.subject.id }).filter(isActiveAttention);
    } catch (error) {
      if (error instanceof ActionError) return [];
      throw error;
    }
  } else {
    let cursor: string | undefined;
    do {
      const page = reader.page({ cursor }, isActiveAttention);
      if (page.unavailable?.length) onIncomplete?.();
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

/**
 * Records what the person did with an entry: the platform's row, by revision, never the owner's. What they saw is never past what the
 * owner has written: a revision from the future is the one in effect now. The caller has already asked whether this call may write.
 */
export function handleAttentionEntry(partition: AttentionPartition, entry: PluginAttentionEntryReference, status: AttentionStatus,
  seenRevision: number, by: string): PluginAttentionEntryRecord {
  const reader = attentionReader(partition), current = reader.get(entry);
  if (current.status === status) return current;
  assertAttentionTransition(current.status, status);
  new AttentionDispositions(partition.db).record(partition.project_id, current.owner_plugin_uuid, current.entry_id, {
    status, seen_revision: Math.min(seenRevision, current.revision), seen_incarnation: current.incarnation,
    content_digest: attentionContentDigest({ ...current, status: current.owner_status }), by, at: new Date().toISOString(),
  });
  attentionChanged(partition.project_id);
  return reader.get(entry);
}
