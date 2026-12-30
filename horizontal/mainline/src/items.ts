import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { actionReferenceOf, resolveActionSubject, pageCaller, pageCursor, pageSize, subjectContextPage, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ActionError, WORK_ITEM_PARTS, isItemBelongingAction, isItemPartAction, parseItemPartReference, platformErrorKind, pluginBehind, requireSynchronous, type ActionCallContext, type ActionClient, type ActionExecutionContext,
  type ActionReference, type ActionSubject, type ActionSubjectContext, type ActionView, type PlacementRelationCandidates, type PlacementRelationCreateInput,
  type PlacementRelationResult, type PlacementRelationSubjectInput, type PlacementRelationTargetInput, type SubjectContextRequest, type WorkItemCompleteResult, type WorkItemCreateInput,
  type WorkItemBelongingResult, type WorkItemCreateResult, type WorkItemDate, type WorkItemNextResult, type WorkItemNextStep, type WorkItemPart, type WorkItemRelatedResult } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPresentationValuesAction, type OwnedPresentationObject, type PresentationValues } from "@molis-ai/molis-work-contracts/platform/presentation";
import { STATE_RING_FAMILIES } from "@molis-ai/molis-work-contracts/platform/ui";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import { MAINLINE_ARRANGE_PERMISSION, WORK_ITEM_KIND, mainlineErrors, type Mainline, type MainlineContentsRequest, type MainlineContentsResult, type MainlineCounts, type MainlineFirstRequest, type MainlineItemDetachRequest,
  type MainlineGroup, type MainlineGroupDefault, type MainlineGroupEditRequest, type MainlineIssue, type MainlineItemCompleteRequest, type MainlineItemConvertRequest,
  type MainlineItemCreateRequest, type MainlineItemMoveRequest, type MainlineItemRemoveRequest, type MainlineItemRenameRequest, type MainlineItemResult,
  type MainlineItemSource, type MainlineObjectCompleteRequest, type MainlineObjectCompleteResult, type MainlineReadRequest, type MainlineReadResult, type MainlineChange, type MainlineHold, type MainlineItemPlace, type MainlineResult, type MainlineRevertRequest, type MainlineSwitchRequest, type WorkItem } from "@molis-ai/molis-work-contracts/services/mainline";
import { untilCancelled } from "./sources.js";
import { INTENTS_SCHEMA } from "./intents.js";
import { putSuggestionsBack, type Suggestion, type SuggestionRow, SUGGESTIONS_SCHEMA, takeSuggestionsOf } from "./suggestions.js";
import { LINKS_SCHEMA, putLinksBack, readOrders, takeLinksOf, type LinkRow } from "./links.js";
import type { BareRelation } from "./relations.js";
import { homeTransaction, readSqliteKeysetPage, withHomeDatabase, type HomeDatabaseResult, type HomeTables } from "@molis-ai/molis-work-storage";

// The mainline's store (specs/work-mainline/contract-design.md §6) and work-item actions (§2–§5): one person's container of work in
// one project. Only names of light items, references and the arrangement are kept (MLN-12); an object's title, state and body are read
// from its owner as the caller each time. The store is borrowed only for synchronous work.

/** The mainline's tables in `home.db` (113-4 ②): registered by the Host's list, opened only through `withHomeDatabase`. No version. */
export const MAINLINE_HOME_TABLES: HomeTables = { block: "home", owner: "horizontal/mainline", schema: `
CREATE TABLE IF NOT EXISTS mainline_items (owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, item_id TEXT NOT NULL,
  name TEXT, source_kind TEXT, source_id TEXT, pending_conversions TEXT, created_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (owner_actor_id, project_id, item_id),
  CHECK ((name IS NULL) != (source_kind IS NULL)), CHECK ((source_kind IS NULL) = (source_id IS NULL)));
CREATE UNIQUE INDEX IF NOT EXISTS mainline_items_source ON mainline_items (owner_actor_id, project_id, source_kind, source_id) WHERE source_kind IS NOT NULL;
CREATE TABLE IF NOT EXISTS mainline_arrangements (owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, revision TEXT NOT NULL, arrangement TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_actor_id, project_id));
CREATE TABLE IF NOT EXISTS mainline_holds (owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, item_id TEXT NOT NULL, subject_kind TEXT NOT NULL, subject_id TEXT NOT NULL, added_at TEXT NOT NULL,
  PRIMARY KEY (owner_actor_id, project_id, item_id, subject_kind, subject_id));
CREATE INDEX IF NOT EXISTS mainline_holds_subject ON mainline_holds (owner_actor_id, project_id, subject_kind, subject_id);
CREATE INDEX IF NOT EXISTS mainline_holds_order ON mainline_holds (owner_actor_id, project_id, item_id, added_at, subject_kind, subject_id);
${LINKS_SCHEMA}${SUGGESTIONS_SCHEMA}${INTENTS_SCHEMA}`,
  // The work items of the project's mainline (specs/work-mainline §6): containers and references only; what they held stays with its owners.
  forgetProject: { id: "mainline", label: { key: "workbench.project-deletion.mainline" }, forget: (db, projectId) => purgeMainlineProject(db, projectId) } };

function purgeMainlineProject(db: DatabaseSync, projectId: string): void {
  for (const table of ["mainline_intents", "mainline_suggestions", "mainline_links", "mainline_holds", "mainline_arrangements", "mainline_items"]) db.prepare(`DELETE FROM ${table} WHERE project_id = ?`).run(projectId);
  // What the personal space keeps of this project's matters goes with them, and what the person answered to it.
  const its = "EXISTS (SELECT 1 FROM json_each(said, '$.parts') part WHERE json_extract(part.value, '$.project') = ?)";
  db.prepare("DELETE FROM mainline_links WHERE EXISTS (SELECT 1 FROM json_each(relation, '$.projects') WHERE value = ?)").run(projectId);
  db.prepare(`DELETE FROM mainline_suggestions WHERE ${its}`).run(projectId);
  // A work item that was taken out keeps them to bring them back with it.
  for (const { rowid, arrangement } of db.prepare("SELECT rowid, arrangement FROM mainline_arrangements WHERE instr(arrangement, ?) > 0").all(projectId) as { rowid: number; arrangement: string }[]) {
    const kept = JSON.parse(arrangement) as Arrangement;
    for (const entry of kept.removed ?? []) {
      entry.suggestions = entry.suggestions.filter(({ said }) => !(JSON.parse(said) as Pick<Suggestion, "parts">).parts.some(({ project }) => project === projectId));
      entry.links = entry.links.filter(({ relation }) => !(JSON.parse(relation) as Pick<BareRelation, "projects">).projects?.includes(projectId));
    }
    db.prepare("UPDATE mainline_arrangements SET arrangement = ? WHERE rowid = ?").run(JSON.stringify(kept), rowid);
  }
}

interface Arrangement {
  groups: MainlineGroup[];
  completed: Array<{ item_id: string; from: string }>;
  current: string | null;
  recent: string[];
  /** What the person wants to do first. It is kept by reference; the line leaves it out once nothing there is that. */
  first?: ActionSubject;
  /** What an item was before it was turned back into a light one, so turning it into that kind again finds the same object. */
  detached?: Record<string, ActionSubject>;
  /** Items taken out in the last `REMOVED_KEPT_MS`, whole, so a removal can be taken back. */
  removed?: RemovedItem[];
}
interface RemovedItem { row: ItemRow & { pending_conversions: string | null; revision: number }; group_id: string; index: number; pinned: boolean; completed: boolean; held: Array<ActionSubject & { added_at: string }>; links: LinkRow[]; suggestions: SuggestionRow[]; at: string }
const REMOVED_KEPT_MS = 30 * 24 * 3_600_000;
type ChangeOf<K extends MainlineChange["of"]> = Extract<MainlineChange, { of: K }>;
interface StoreScope { db: DatabaseSync; actorId: string; projectId: string; now: () => string; changed?: (projectId: string) => void }
interface ConversionRequest extends WorkItemCreateInput { kind: string; provider_id: string }
interface ItemRow extends Record<string, SQLOutputValue> { item_id: string; name: string | null; source_kind: string | null; source_id: string | null; created_at: string }

const DEFAULT_GROUPS: readonly MainlineGroupDefault[] = ["now", "next", "waiting"];
const fresh = (): Arrangement => ({ groups: DEFAULT_GROUPS.map(name => ({ group_id: name, default: name, items: [] })), completed: [], current: null, recent: [] });
const missing = () => mainlineErrors.item_missing("Mainline item not found", { key: "workbench.mainline.error.item-missing" });
// The Host holds the Home's exclusive writer lock (C-12). Only a live call blocks edits; a crash leaves its replay input, never a lock.
const conversionsInFlight = new Set<string>();
const HELD_SELECT = "SELECT added_at, subject_kind, subject_id FROM mainline_holds WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?";
const HELD_ORDER = ["added_at", "subject_kind", "subject_id"];
const heldSubject = (row: Record<string, SQLOutputValue>): ActionSubject => ({ kind: String(row.subject_kind), id: String(row.subject_id) });
const itemOfRow = (row: ItemRow): WorkItem => ({ item_id: row.item_id, ...(row.name !== null ? { name: row.name } : {}),
  ...(row.source_kind !== null ? { source: { kind: row.source_kind, id: row.source_id! } } : {}), created_at: row.created_at });

function nonblankName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new ActionError("actions.input_invalid", "Empty item or group name", { text_key: "workbench.mainline.error.name-required" });
  return trimmed;
}
/** Where an unfinished item stands, or undefined. */
function placeOf(arrangement: Arrangement, itemId: string): MainlineItemPlace | undefined {
  for (const { group_id, items } of arrangement.groups) {
    const index = items.findIndex(entry => entry.item_id === itemId);
    if (index >= 0) return { group_id, index, pinned: items[index]!.pinned };
  }
  return undefined;
}
/** `index` is a place in the group as it is shown; pinned ones stay ahead of the rest. */
function putAt(group: MainlineGroup, itemId: string, { index, pinned }: Pick<MainlineItemPlace, "index" | "pinned">): void {
  const pins = group.items.filter(entry => entry.pinned).length;
  group.items.splice(pinned ? Math.min(index, pins) : Math.min(Math.max(index, pins), group.items.length), 0, { item_id: itemId, pinned });
}
function placeInGroup(arrangement: Arrangement, itemId: string, groupId?: string): void {
  const group = groupId === undefined ? arrangement.groups[0] : arrangement.groups.find(candidate => candidate.group_id === groupId);
  if (!group) throw mainlineErrors.item_missing("Mainline group not found", { key: "workbench.mainline.error.group-missing" });
  group.items.push({ item_id: itemId, pinned: false });
}
function loadArrangement(scope: StoreScope): { revision: string; arrangement: Arrangement } {
  const row = scope.db.prepare("SELECT revision, arrangement FROM mainline_arrangements WHERE owner_actor_id = ? AND project_id = ?")
    .get(scope.actorId, scope.projectId) as { revision: string; arrangement: string } | undefined;
  return row ? { revision: row.revision, arrangement: JSON.parse(row.arrangement) as Arrangement } : { revision: "0", arrangement: fresh() };
}
function saveArrangement(scope: StoreScope, revision: string, arrangement: Arrangement): void {
  const next = `${Number(revision.split(".")[0]) + 1}.${randomUUID()}`, at = scope.now();
  scope.db.prepare(`INSERT INTO mainline_arrangements (owner_actor_id, project_id, revision, arrangement, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (owner_actor_id, project_id) DO UPDATE SET revision = excluded.revision, arrangement = excluded.arrangement, updated_at = excluded.updated_at`)
    .run(scope.actorId, scope.projectId, next, JSON.stringify(arrangement), at);
  scope.changed?.(scope.projectId);
}
function writeArrangement<T>(scope: StoreScope, change: (arrangement: Arrangement) => HomeDatabaseResult<T>): T {
  return homeTransaction(scope.db, () => {
    const { revision, arrangement } = loadArrangement(scope);
    const result = change(arrangement);
    saveArrangement(scope, revision, arrangement);
    return result;
  });
}
function insertItemRow(scope: StoreScope, item: WorkItem): void {
  scope.db.prepare("INSERT INTO mainline_items (owner_actor_id, project_id, item_id, name, source_kind, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(scope.actorId, scope.projectId, item.item_id, item.name ?? null, item.source?.kind ?? null, item.source?.id ?? null, item.created_at);
}
function checkConversionIdle(store: MainlineStore, scope: StoreScope, itemId: string): string {
  const key = JSON.stringify([scope.db.location(), scope.actorId, scope.projectId, itemId]);
  if (conversionsInFlight.has(key)) throw mainlineErrors.conflict("Item conversion in progress", { key: "workbench.mainline.error.converting" }, { current: store.read() });
  return key;
}
function insertHoldRow(store: MainlineStore, scope: StoreScope, itemId: string, subject: ActionSubject): boolean {
  store.checkHold(itemId, subject);
  return scope.db.prepare(`INSERT INTO mainline_holds (owner_actor_id, project_id, item_id, subject_kind, subject_id, added_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (owner_actor_id, project_id, item_id, subject_kind, subject_id) DO NOTHING`)
    .run(scope.actorId, scope.projectId, itemId, subject.kind, subject.id, scope.now()).changes > 0;
}

/** One person's mainline in one project. */
export class MainlineStore {
  readonly scope: StoreScope;
  constructor(private readonly db: DatabaseSync, private readonly actorId: string, private readonly projectId: string,
    private readonly now: () => string = () => new Date().toISOString(), changed?: (projectId: string) => void, private readonly tellsOrders = true) {
    if (!actorId || !projectId) throw new ActionError("actions.scope_mismatch", "Mainline access requires a person in a project", { text_key: "common.error.forbidden" });
    this.scope = { db, actorId, projectId, now, ...(changed ? { changed } : {}) };
  }

  item(itemId: string): WorkItem | null { return this.itemWithRevision(itemId)?.item ?? null; }
  itemWithRevision(itemId: string): { item: WorkItem; revision: string } | null {
    const row = this.db.prepare("SELECT item_id, name, source_kind, source_id, created_at, revision FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?")
      .get(this.actorId, this.projectId, itemId) as (ItemRow & { revision: number }) | undefined;
    return row ? { item: itemOfRow(row), revision: String(row.revision) } : null;
  }
  itemOf(source: ActionSubject): WorkItem | null {
    const row = this.db.prepare("SELECT item_id, name, source_kind, source_id, created_at FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? AND source_kind = ? AND source_id = ?")
      .get(this.actorId, this.projectId, source.kind, source.id) as ItemRow | undefined;
    return row ? itemOfRow(row) : null;
  }
  read(): Mainline {
    const { revision, arrangement } = loadArrangement(this.scope);
    const completed = arrangement.completed.map(entry => entry.item_id);
    const named = new Set([...arrangement.groups.flatMap(group => group.items.map(entry => entry.item_id)), ...completed]);
    const items = (this.db.prepare("SELECT item_id, name, source_kind, source_id, created_at FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? ORDER BY created_at, item_id")
      .all(this.actorId, this.projectId) as ItemRow[]).filter(row => named.has(row.item_id)).map(row => ({ ...itemOfRow(row), ...(arrangement.detached?.[row.item_id] ? { was: arrangement.detached[row.item_id]! } : {}) }));
    return { revision, items, groups: arrangement.groups, completed, completed_total: arrangement.completed.length, current: arrangement.current, recent: arrangement.recent, first: arrangement.first ?? null,
      orders: this.tellsOrders ? readOrders(this.scope).flatMap(order => named.has(order.first) && named.has(order.then) && !completed.includes(order.then) ? [{ ...order, ...(completed.includes(order.first) ? { first_done: true as const } : {}) }] : []) : [] };
  }
  held(itemId: string): ActionSubject[] {
    if (!this.item(itemId)) throw missing();
    return this.db.prepare(`${HELD_SELECT} ORDER BY ${HELD_ORDER.join(", ")}`).all(this.actorId, this.projectId, itemId).map(heldSubject);
  }
  heldPage(itemId: string, request: PageRequest, reader: string) {
    const page = readSqliteKeysetPage(this.db, request, HELD_SELECT, [this.actorId, this.projectId, itemId], HELD_ORDER, reader, ["mainline.held", this.actorId, this.projectId, itemId]);
    return { held: page.items.map(heldSubject), next_cursor: page.next_cursor };
  }
  holding(subject: ActionSubject): string[] {
    return (this.db.prepare("SELECT item_id FROM mainline_holds WHERE owner_actor_id = ? AND project_id = ? AND subject_kind = ? AND subject_id = ? ORDER BY added_at, item_id")
      .all(this.actorId, this.projectId, subject.kind, subject.id) as Array<{ item_id: string }>).map(row => row.item_id);
  }
  /** `requestKey` names the request that asks: sent again, it gives the item it made the first time. */
  createLight(name: string, groupId?: string, requestKey?: string): { item: WorkItem; created: boolean } {
    const item_id = requestKey === undefined ? randomUUID() : uuidFromDigest(sha256Json([this.actorId, this.projectId, requestKey]));
    const item: WorkItem = { item_id, name: nonblankName(name), created_at: this.now() };
    return writeArrangement(this.scope, arrangement => { const made = this.item(item_id); if (made) return { item: made, created: false }; placeInGroup(arrangement, item.item_id, groupId); insertItemRow(this.scope, item); return { item, created: true }; });
  }
  /** Each kind can have one unanswered request. Never send its key with a new name or to a different installation. */
  beginConversion(itemId: string, target: Omit<ConversionRequest, "name">): { request: ConversionRequest; previous?: string | null; release(): void } {
    const key = checkConversionIdle(this, this.scope, itemId);
    const attempt = homeTransaction(this.db, () => {
      const row = this.db.prepare("SELECT name, pending_conversions FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?")
        .get(this.actorId, this.projectId, itemId) as { name: string | null; pending_conversions: string | null } | undefined;
      if (!row) throw missing();
      if (!row.name) throw new ActionError("actions.input_invalid", "Work item already has a source", { text_key: "workbench.mainline.error.already-converted" });
      const pending = JSON.parse(row.pending_conversions ?? "[]") as ConversionRequest[];
      const original = pending.find(entry => entry.kind === target.kind);
      if (original) {
        if (original.provider_id !== target.provider_id) throw mainlineErrors.source_unavailable("Original conversion provider unavailable", { key: "workbench.mainline.error.source-unavailable" });
        if (original.name !== row.name) throw mainlineErrors.conflict("Restore the original name to retry this conversion or choose another kind",
          { key: "workbench.mainline.error.conversion-renamed", args: { name: original.name } }, { current: this.read(), original_name: original.name, kind: original.kind });
        return { request: original };
      }
      const request = { ...target, name: row.name };
      this.db.prepare("UPDATE mainline_items SET pending_conversions = ? WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?")
        .run(JSON.stringify([...pending, request]), this.actorId, this.projectId, itemId);
      return { request, previous: row.pending_conversions };
    });
    conversionsInFlight.add(key);
    return { ...attempt, release: () => { conversionsInFlight.delete(key); } };
  }
  refuseConversion(itemId: string, previous: string | null): void {
    homeTransaction(this.db, () => {
      this.db.prepare("UPDATE mainline_items SET pending_conversions = ? WHERE owner_actor_id = ? AND project_id = ? AND item_id = ? AND source_kind IS NULL")
        .run(previous, this.actorId, this.projectId, itemId);
    });
  }
  createFromSource(source: ActionSubject, groupId?: string): { item: WorkItem; created: boolean } {
    if (source.kind === WORK_ITEM_KIND) throw new ActionError("actions.input_invalid", "Cannot convert a work item to a work item", { text_key: "workbench.mainline.error.nested-item-forbidden" });
    const existing = this.itemOf(source);
    if (existing) return { item: existing, created: false };
    const item: WorkItem = { item_id: randomUUID(), source: { kind: source.kind, id: source.id }, created_at: this.now() };
    return writeArrangement(this.scope, arrangement => {
      const prior = this.itemOf(source);
      if (prior) return { item: prior, created: false };
      placeInGroup(arrangement, item.item_id, groupId); insertItemRow(this.scope, item);
      return { item, created: true };
    });
  }
  convert(itemId: string, source: ActionSubject, originalName: string): WorkItem {
    return writeArrangement(this.scope, arrangement => {
      if (this.itemOf(source)) throw mainlineErrors.conflict("Subject is already another work item", { key: "workbench.mainline.error.already-item" }, { current: this.read() });
      const result = this.db.prepare("UPDATE mainline_items SET name = NULL, pending_conversions = NULL, source_kind = ?, source_id = ?, revision = revision + 1 WHERE owner_actor_id = ? AND project_id = ? AND item_id = ? AND name = ?")
        .run(source.kind, source.id, this.actorId, this.projectId, itemId, originalName);
      if (!result.changes) throw this.item(itemId) ? mainlineErrors.conflict("Item changed during conversion", { key: "common.error.conflict" }, { current: this.read() }) : missing();
      delete arrangement.detached?.[itemId];
      return this.item(itemId)!;
    });
  }
  detachedFrom(itemId: string, kind: string): ActionSubject | undefined {
    const before = loadArrangement(this.scope).arrangement.detached?.[itemId];
    return before?.kind === kind ? before : undefined;
  }
  /** Only the binding goes: the item keeps the name it was shown under and holds the object it came from. */
  detach(itemId: string, source: ActionSubject, name: string): { item: WorkItem; undo: MainlineChange } {
    return writeArrangement(this.scope, arrangement => {
      const result = this.db.prepare("UPDATE mainline_items SET name = ?, source_kind = NULL, source_id = NULL, revision = revision + 1 WHERE owner_actor_id = ? AND project_id = ? AND item_id = ? AND source_kind = ? AND source_id = ?")
        .run(nonblankName(name), this.actorId, this.projectId, itemId, source.kind, source.id);
      if (!result.changes) throw this.item(itemId) ? mainlineErrors.conflict("Item changed meanwhile", { key: "common.error.conflict" }, { current: this.read() }) : missing();
      const held = insertHoldRow(this, this.scope, itemId, source), item = this.item(itemId)!;
      arrangement.detached = { ...arrangement.detached, [itemId]: source };
      return { item, undo: { of: "source" as const, item_id: itemId, source: { kind: source.kind, id: source.id }, name: item.name!, held } };
    });
  }
  /** Each of these answers what it changed, for `revert`; nothing when it left things as they were. */
  setFirst(subject: ActionSubject | null): MainlineChange | undefined {
    return writeArrangement(this.scope, arrangement => {
      const before = arrangement.first ?? null, after = subject && { kind: subject.kind, id: subject.id };
      if (after) arrangement.first = after;
      else delete arrangement.first;
      return isDeepStrictEqual(before, after) ? undefined : { of: "first" as const, before, after };
    });
  }
  rename(itemId: string, name: string): MainlineChange | undefined {
    return homeTransaction(this.db, () => {
      const { revision, arrangement } = loadArrangement(this.scope);
      const item = this.item(itemId);
      if (!item) throw missing();
      if (item.source) throw new ActionError("actions.input_invalid", "Source owns the item name", { text_key: "workbench.mainline.error.rename-at-source" });
      const next = nonblankName(name);
      if (next === item.name) return undefined;
      checkConversionIdle(this, this.scope, itemId);
      this.db.prepare("UPDATE mainline_items SET name = ?, revision = revision + 1 WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?")
        .run(next, this.actorId, this.projectId, itemId);
      saveArrangement(this.scope, revision, arrangement);
      return { of: "name" as const, item_id: itemId, before: item.name!, after: next };
    });
  }
  move(itemId: string, groupId: string, index: number, pinned?: boolean): MainlineChange | undefined {
    return writeArrangement(this.scope, arrangement => {
      const from = arrangement.groups.find(group => group.items.some(entry => entry.item_id === itemId));
      const to = arrangement.groups.find(group => group.group_id === groupId);
      if (!from) throw this.item(itemId) ? new ActionError("actions.input_invalid", "Cannot move a completed item", { text_key: "workbench.mainline.error.restore-first" }) : missing();
      if (!to) throw mainlineErrors.item_missing("Mainline group not found", { key: "workbench.mainline.error.group-missing" });
      const before = placeOf(arrangement, itemId)!;
      from.items = from.items.filter(entry => entry.item_id !== itemId);
      putAt(to, itemId, { index, pinned: pinned ?? before.pinned });
      const after = placeOf(arrangement, itemId)!;
      return isDeepStrictEqual(before, after) ? undefined : { of: "place" as const, item_id: itemId, before, after };
    });
  }
  complete(itemId: string, completed: boolean): MainlineChange | undefined {
    return homeTransaction(this.db, () => {
      const { revision, arrangement } = loadArrangement(this.scope);
      const group = arrangement.groups.find(candidate => candidate.items.some(entry => entry.item_id === itemId));
      const done = arrangement.completed.findIndex(entry => entry.item_id === itemId);
      let change: MainlineChange;
      if (completed) {
        if (!group) return undefined;
        change = { of: "done", item_id: itemId, before: placeOf(arrangement, itemId)!, current: arrangement.current === itemId, recent: arrangement.recent.indexOf(itemId) };
        group.items = group.items.filter(entry => entry.item_id !== itemId);
        arrangement.completed.unshift({ item_id: itemId, from: group.group_id });
        arrangement.recent = arrangement.recent.filter(id => id !== itemId);
        if (arrangement.current === itemId) arrangement.current = null;
      } else {
        if (done < 0) return undefined;
        const [entry] = arrangement.completed.splice(done, 1);
        placeInGroup(arrangement, itemId, arrangement.groups.some(candidate => candidate.group_id === entry!.from) ? entry!.from : undefined);
        change = { of: "reopened", item_id: itemId, from: entry!.from, index: done, after: placeOf(arrangement, itemId)! };
      }
      saveArrangement(this.scope, revision, arrangement);
      return change;
    });
  }
  remove(itemId: string): void {
    writeArrangement(this.scope, arrangement => {
      const row = this.db.prepare("SELECT item_id, name, source_kind, source_id, pending_conversions, created_at, revision FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?")
        .get(this.actorId, this.projectId, itemId) as RemovedItem["row"] | undefined;
      if (!row) throw missing();
      checkConversionIdle(this, this.scope, itemId);
      const group = arrangement.groups.find(candidate => candidate.items.some(entry => entry.item_id === itemId)), done = arrangement.completed.findIndex(entry => entry.item_id === itemId);
      const index = group ? group.items.findIndex(entry => entry.item_id === itemId) : Math.max(0, done), at = this.now();
      arrangement.removed = [...(arrangement.removed ?? []).filter(entry => Date.parse(at) - Date.parse(entry.at) < REMOVED_KEPT_MS), { row: { ...row },
        group_id: group?.group_id ?? arrangement.completed[done]?.from ?? arrangement.groups[0]!.group_id, index, pinned: group?.items[index]?.pinned ?? false, completed: !group && done >= 0, at,
        held: this.db.prepare(`${HELD_SELECT} ORDER BY ${HELD_ORDER.join(", ")}`).all(this.actorId, this.projectId, itemId).map(held => ({ ...heldSubject(held), added_at: String(held.added_at) })), links: takeLinksOf(this.scope, itemId), suggestions: takeSuggestionsOf(this.scope, itemId) }];
      for (const group of arrangement.groups) group.items = group.items.filter(entry => entry.item_id !== itemId);
      arrangement.completed = arrangement.completed.filter(entry => entry.item_id !== itemId);
      delete arrangement.detached?.[itemId];
      arrangement.recent = arrangement.recent.filter(id => id !== itemId);
      if (arrangement.current === itemId) arrangement.current = null;
      this.db.prepare("DELETE FROM mainline_holds WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?").run(this.actorId, this.projectId, itemId);
      this.db.prepare("DELETE FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?").run(this.actorId, this.projectId, itemId);
    });
  }
  /** Takes a removal back: the same item, in its group (the first one when that is gone) and holding what it held. */
  restore(itemId: string): void {
    writeArrangement(this.scope, arrangement => {
      const kept = arrangement.removed?.find(entry => entry.row.item_id === itemId);
      if (!kept || Date.parse(this.now()) - Date.parse(kept.at) >= REMOVED_KEPT_MS) throw missing();
      const { row } = kept;
      if (row.source_kind !== null && this.itemOf({ kind: row.source_kind, id: row.source_id! })) {
        throw mainlineErrors.conflict("Subject is already another work item", { key: "workbench.mainline.error.already-item" }, { current: this.read() });
      }
      arrangement.removed = arrangement.removed!.filter(entry => entry !== kept);
      this.db.prepare("INSERT INTO mainline_items (owner_actor_id, project_id, item_id, name, source_kind, source_id, pending_conversions, created_at, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(this.actorId, this.projectId, itemId, row.name, row.source_kind, row.source_id, row.pending_conversions, row.created_at, row.revision + 1);
      const hold = this.db.prepare("INSERT INTO mainline_holds (owner_actor_id, project_id, item_id, subject_kind, subject_id, added_at) VALUES (?, ?, ?, ?, ?, ?)");
      for (const subject of kept.held) hold.run(this.actorId, this.projectId, itemId, subject.kind, subject.id, subject.added_at);
      putLinksBack(this.scope, kept.links); putSuggestionsBack(this.scope, kept.suggestions);
      const group = arrangement.groups.find(candidate => candidate.group_id === kept.group_id) ?? arrangement.groups[0]!;
      if (kept.completed) arrangement.completed.splice(Math.min(kept.index, arrangement.completed.length), 0, { item_id: itemId, from: group.group_id });
      else putAt(group, itemId, kept);
    });
  }
  editGroups(request: MainlineGroupEditRequest): MainlineChange | undefined {
    return writeArrangement(this.scope, (arrangement): MainlineChange | undefined => {
      const at = "group_id" in request ? arrangement.groups.findIndex(group => group.group_id === request.group_id) : -1;
      if (request.op !== "add" && at < 0) throw mainlineErrors.item_missing("Mainline group not found", { key: "workbench.mainline.error.group-missing" });
      if (request.op === "add") {
        const made = { group_id: randomUUID(), name: nonblankName(request.name) };
        arrangement.groups.splice(Math.min(request.index ?? arrangement.groups.length, arrangement.groups.length), 0, { ...made, items: [] });
        return { of: "group_added", ...made };
      } else if (request.op === "rename") {
        const group = arrangement.groups[at]!, after = nonblankName(request.name);
        arrangement.groups[at] = { ...group, name: after };
        return group.name === after ? undefined : { of: "group_renamed", group_id: group.group_id, before: group.name ?? null, after };
      } else if (request.op === "delete") {
        if (arrangement.groups.length === 1) throw new ActionError("actions.input_invalid", "Cannot remove the last group", { text_key: "workbench.mainline.error.last-group" });
        const [gone] = arrangement.groups.splice(at, 1), heir = arrangement.groups[Math.max(0, at - 1)]!;
        const pinnedFirst = (entries: MainlineGroup["items"]) => [...entries.filter(entry => entry.pinned), ...entries.filter(entry => !entry.pinned)];
        heir.items = pinnedFirst([...heir.items, ...gone!.items]);
        const completed = arrangement.completed.filter(entry => entry.from === gone!.group_id);
        for (const entry of completed) entry.from = heir.group_id;
        return { of: "group_deleted", group: gone!, index: at, into: heir.group_id, completed: completed.map(entry => entry.item_id) };
      } else {
        const [group] = arrangement.groups.splice(at, 1), after = Math.min(request.index, arrangement.groups.length);
        arrangement.groups.splice(after, 0, group!);
        return after === at ? undefined : { of: "group_moved", group_id: group!.group_id, before: at, after };
      }
    });
  }
  switchTo(itemId: string | null): MainlineChange | undefined {
    return writeArrangement(this.scope, arrangement => {
      const { current: before, recent } = arrangement;
      if (itemId !== null) {
        if (!arrangement.groups.some(group => group.items.some(entry => entry.item_id === itemId))) {
          throw this.item(itemId) ? new ActionError("actions.input_invalid", "Cannot switch to a completed item", { text_key: "workbench.mainline.error.restore-first" }) : missing();
        }
        arrangement.recent = [itemId, ...arrangement.recent.filter(id => id !== itemId)];
      }
      arrangement.current = itemId;
      return before === itemId ? undefined : { of: "current" as const, before, after: itemId, recent };
    });
  }
  /** Which items hold it, since when each. */
  private holdsOf(subject: ActionSubject): MainlineHold[] {
    return (this.db.prepare("SELECT item_id, added_at FROM mainline_holds WHERE owner_actor_id = ? AND project_id = ? AND subject_kind = ? AND subject_id = ? ORDER BY added_at, item_id")
      .all(this.actorId, this.projectId, subject.kind, subject.id) as unknown as MainlineHold[]).map(row => ({ ...row }));
  }
  private holdsChange({ kind, id }: ActionSubject, write: () => MainlineHold[] | void): MainlineChange | undefined {
    return homeTransaction(this.db, () => {
      const subject = { kind, id }, before = this.holdsOf(subject), also = write() ?? [], after = this.holdsOf(subject);
      return isDeepStrictEqual(before, after) && !also.length ? undefined : { of: "holds" as const, subject, before: [...before, ...also], after };
    });
  }
  hold(itemId: string, subject: ActionSubject): MainlineChange | undefined { return this.holdsChange(subject, () => { if (this.put(itemId, subject)) this.moved(); }); }
  /** Within a write that is under way. */
  put(itemId: string, subject: ActionSubject): boolean { return insertHoldRow(this, this.scope, itemId, subject); }
  /** The same: false when it was not in there any more. */
  takeOut(itemId: string, subject: ActionSubject): boolean {
    return Number(this.db.prepare("DELETE FROM mainline_holds WHERE owner_actor_id = ? AND project_id = ? AND subject_kind = ? AND subject_id = ? AND item_id = ?")
      .run(this.actorId, this.projectId, subject.kind, subject.id, itemId).changes) > 0;
  }
  /** What an item holds is part of what a page shows of the matters: a change of it moves their revision too. `unchosen`: no longer what the person does first. */
  moved(unchosen: ActionSubject | null = null): void {
    const { revision, arrangement } = loadArrangement(this.scope);
    if (unchosen && arrangement.first && subjectKey(arrangement.first) === subjectKey(unchosen)) delete arrangement.first;
    saveArrangement(this.scope, revision, arrangement);
  }
  checkHold(itemId: string, subject: ActionSubject): void {
    if (subject.kind === WORK_ITEM_KIND) throw new ActionError("actions.input_invalid", "Cannot nest work items", { text_key: "workbench.mainline.error.nested-item-forbidden" });
    if (!this.item(itemId)) throw missing();
  }
  placeOnly(itemId: string | null, subject: ActionSubject): MainlineChange | undefined {
    return this.holdsChange(subject, () => {
      const added = itemId !== null && insertHoldRow(this, this.scope, itemId, subject);
      // Its one place is chosen now: an item removed before does not take it back when the removal is undone.
      const { revision, arrangement } = loadArrangement(this.scope), same = (held: ActionSubject) => held.kind === subject.kind && held.id === subject.id;
      const removed = arrangement.removed?.filter(entry => entry.held.some(same)) ?? [];
      const also = removed.flatMap(entry => entry.held.filter(same).map(({ added_at }) => ({ item_id: entry.row.item_id, added_at })));
      for (const entry of removed) entry.held = entry.held.filter(held => !same(held));
      const taken = this.db.prepare("DELETE FROM mainline_holds WHERE owner_actor_id = ? AND project_id = ? AND subject_kind = ? AND subject_id = ? AND (? IS NULL OR item_id != ?)")
        .run(this.actorId, this.projectId, subject.kind, subject.id, itemId, itemId).changes;
      if (removed.length || added || taken) saveArrangement(this.scope, revision, arrangement);
      return also;
    });
  }
  release(itemId: string, subject: ActionSubject): MainlineChange | undefined {
    return this.holdsChange(subject, () => {
      if (!this.item(itemId)) throw missing();
      if (this.takeOut(itemId, subject)) this.moved();
    });
  }

  private changedSince(): ActionError { return mainlineErrors.conflict("What this changed stands otherwise now", { key: "common.error.conflict" }, { current: this.read() }); }
  /** Refuses a change of who holds an object that no longer stands as it was left. */
  checkHolds(change: ChangeOf<"holds">): void { if (!isDeepStrictEqual(this.holdsOf(change.subject), change.after)) throw this.changedSince(); }
  /** Puts back exactly what one write changed, and refuses once that stands otherwise. */
  revert(change: Exclude<MainlineChange, ChangeOf<"serves">>): void {
    if (change.of === "made") {
      const kept = this.itemWithRevision(change.item_id), place = placeOf(loadArrangement(this.scope).arrangement, change.item_id);
      if (kept?.revision !== "1" || place?.group_id !== change.group_id || place.pinned || !isDeepStrictEqual(this.held(change.item_id), change.held)) throw this.changedSince();
      this.remove(change.item_id);
      return;
    }
    if (change.of === "name") {
      if (this.item(change.item_id)?.name !== change.after) throw this.changedSince();
      this.rename(change.item_id, change.before);
      return;
    }
    if (change.of === "source") {
      checkConversionIdle(this, this.scope, change.item_id);
      this.convert(change.item_id, change.source, change.name);
      if (change.held) this.takeOut(change.item_id, change.source);
      return;
    }
    writeArrangement(this.scope, arrangement => {
      const { groups } = arrangement, groupOf = (id: string) => { const group = groups.find(one => one.group_id === id); if (!group) throw this.changedSince(); return group; };
      const stands = (now: unknown, left: unknown) => { if (!isDeepStrictEqual(now, left)) throw this.changedSince(); };
      const open = (id: string) => placeOf(arrangement, id) !== undefined;
      switch (change.of) {
        case "place": case "reopened": {
          stands(placeOf(arrangement, change.item_id), change.after);
          const from = groupOf(change.after.group_id), to = groupOf(change.of === "place" ? change.before.group_id : change.from);
          from.items = from.items.filter(entry => entry.item_id !== change.item_id);
          if (change.of === "place") putAt(to, change.item_id, change.before);
          else {
            arrangement.completed.splice(Math.min(change.index, arrangement.completed.length), 0, { item_id: change.item_id, from: change.from });
            arrangement.recent = arrangement.recent.filter(id => id !== change.item_id);
            if (arrangement.current === change.item_id) arrangement.current = null;
          }
          return;
        }
        case "done": {
          const at = arrangement.completed.findIndex(entry => entry.item_id === change.item_id && entry.from === change.before.group_id);
          if (at < 0) throw this.changedSince();
          arrangement.completed.splice(at, 1);
          putAt(groupOf(change.before.group_id), change.item_id, change.before);
          if (change.recent >= 0) arrangement.recent.splice(Math.min(change.recent, arrangement.recent.length), 0, change.item_id);
          if (change.current) arrangement.current ??= change.item_id;
          return;
        }
        case "first":
          stands(arrangement.first ?? null, change.after);
          if (change.before) arrangement.first = change.before; else delete arrangement.first;
          return;
        case "current":
          stands(arrangement.current, change.after);
          if (change.before !== null && !open(change.before)) throw this.changedSince();
          arrangement.current = change.before;
          arrangement.recent = change.recent.filter(open);
          return;
        case "group_added": {
          const group = groupOf(change.group_id);
          stands([group.name, group.items, arrangement.completed.some(entry => entry.from === change.group_id)], [change.name, [], false]);
          if (groups.length === 1) throw this.changedSince();
          arrangement.groups = groups.filter(one => one !== group);
          return;
        }
        case "group_renamed": {
          const group = groupOf(change.group_id);
          stands(group.name, change.after);
          if (change.before === null) delete group.name; else group.name = change.before;
          return;
        }
        case "group_deleted": {
          const heir = groupOf(change.into), back = new Set(change.group.items.map(entry => entry.item_id));
          if (groups.some(one => one.group_id === change.group.group_id)) throw this.changedSince();
          stands(heir.items.filter(entry => back.has(entry.item_id)), change.group.items);
          heir.items = heir.items.filter(entry => !back.has(entry.item_id));
          for (const entry of arrangement.completed) if (entry.from === change.into && change.completed.includes(entry.item_id)) entry.from = change.group.group_id;
          groups.splice(Math.min(change.index, groups.length), 0, change.group);
          return;
        }
        case "group_moved": {
          const group = groupOf(change.group_id);
          stands(groups.indexOf(group), change.after);
          groups.splice(change.after, 1);
          groups.splice(Math.min(change.before, groups.length), 0, group);
          return;
        }
        case "holds": {
          this.checkHolds(change);
          const { subject } = change, removed = arrangement.removed ?? [];
          for (const { item_id } of change.after) if (!change.before.some(one => one.item_id === item_id)) this.takeOut(item_id, subject);
          const hold = this.db.prepare("INSERT INTO mainline_holds (owner_actor_id, project_id, item_id, subject_kind, subject_id, added_at) VALUES (?, ?, ?, ?, ?, ?)");
          for (const { item_id, added_at } of change.before) {
            if (change.after.some(one => one.item_id === item_id)) continue;
            // An item removed since, or before, takes it back with its own removal.
            const gone = removed.find(entry => entry.row.item_id === item_id);
            if (gone) gone.held.push({ ...subject, added_at });
            else { this.checkHold(item_id, subject); hold.run(this.actorId, this.projectId, item_id, subject.kind, subject.id, added_at); }
          }
          return;
        }
      }
    });
  }
}

// ---- item sources and actions -----------------------------------------------------------------------------------------------------

/** What the Host gives the service for one call: the Home directory and the item sources its trusted catalog declares in this project. */
export interface MainlineItemPorts {
  readonly homeDirectory: string;
  declarations(caller: ActionCallContext): Promise<readonly ItemDeclaration[]>;
  readonly now?: () => string;
  /** The arrangement of this project was written, whoever wrote it: pages that show it read it again. Said inside the write, so the listener waits for its commit. */
  changed?(projectId: string): void;
}

export function withMainlineStore<T>(ports: MainlineItemPorts, caller: ActionCallContext, work: (store: MainlineStore) => HomeDatabaseResult<T>): T {
  const projectId = caller.project_id;
  if (!projectId) throw new ActionError("actions.project_required", "Mainline needs a project", { text_key: "workbench.mainline.error.project-required" });
  return withHomeDatabase(ports.homeDirectory, MAINLINE_HOME_TABLES, library => work(new MainlineStore(library.writer, caller.actor_id, projectId, ports.now, ports.changed, !pluginBehind(caller))));
}
export type ItemDeclaration = OwnedPresentationObject & { readonly provider_id: string };

const referenceOf = actionReferenceOf;
const subjectKey = (subject: ActionSubject) => JSON.stringify([subject.kind, subject.id]);
const asTarget = (itemId: string): ActionSubject => ({ kind: WORK_ITEM_KIND, id: itemId });
const codeOf = (error: unknown) => error instanceof ActionError ? error.code : "actions.execution_failed";

interface ItemSource { kind: string; owner: string; provider_id: string; date?: WorkItemDate; parts: Partial<Record<WorkItemPart, Required<ActionReference>>> }

async function itemSources(caller: ActionCallContext, client: ActionClient, ports: MainlineItemPorts, directory?: readonly ActionView[],
  declarations?: readonly ItemDeclaration[]): Promise<ItemSource[]> {
  const declared = (declarations ?? await ports.declarations(caller)).filter(object => object.item);
  if (!declared.length) return [];
  const views = directory ?? await client.discover(caller);
  return declared.map(object => {
    const parts: ItemSource["parts"] = {};
    for (const part of Object.keys(WORK_ITEM_PARTS) as WorkItemPart[]) {
      const ref = parseItemPartReference(object.item![part]);
      const view = ref && views.find(candidate => candidate.capability_id === ref.capability_id
        && candidate.provider.provider_id === object.provider_id && candidate.availability.available);
      if (view && isItemPartAction(view, part, object.kind, object.item!.date)) parts[part] = referenceOf(view);
    }
    return { kind: object.kind, owner: object.owner, provider_id: object.provider_id, parts, ...(parts.create && object.item!.date ? { date: object.item!.date } : {}) };
  });
}

function sourceOf(sources: readonly ItemSource[], kind: string, part?: WorkItemPart): ItemSource {
  const source = sources.find(candidate => candidate.kind === kind);
  if (!source || (part && !source.parts[part])) {
    throw mainlineErrors.source_unavailable("Source does not offer item conversion", { key: "workbench.mainline.error.source-unavailable" });
  }
  return source;
}

async function readable(caller: ActionCallContext, client: ActionClient, subject: ActionSubject, directory?: readonly ActionView[]): Promise<ActionSubjectContext> {
  if (subject.kind === WORK_ITEM_KIND) {
    throw new ActionError("actions.input_invalid", "Cannot nest or reconvert a work item", { text_key: "workbench.mainline.error.nested-item-forbidden" });
  }
  try { return (await resolveActionSubject(client, { ...caller, query_only: true }, subject, directory)).context; }
  catch (error) {
    caller.signal?.throwIfAborted();
    throw mainlineErrors.subject_unreadable("Item subject is unreadable", { key: "workbench.mainline.error.subject-unreadable" }, { code: codeOf(error) });
  }
}

const sourceRequestId = (caller: ActionCallContext, requestId: string | undefined, kind: string, what: readonly string[]) => `mainline:${createHash("sha256")
  .update(JSON.stringify([caller.actor_id, caller.project_id ?? null, requestId ?? caller.call_id ?? randomUUID(), kind, ...what])).digest("hex").slice(0, 40)}`;

/** The day goes only to a source that takes one; one that needs it is not asked to make anything without it. */
function sourceDay(source: ItemSource, date: string | undefined): { date?: string } {
  if (date !== undefined && !source.date) throw new ActionError("actions.input_invalid", "This source takes no date", { text_key: "workbench.mainline.error.date-not-taken" });
  if (date === undefined && source.date === "required") throw new ActionError("actions.input_invalid", "This source needs a date", { text_key: "workbench.mainline.error.date-required" });
  return date === undefined ? {} : { date };
}

async function makeSource(caller: ActionExecutionContext, client: ActionClient, source: ItemSource, name: string, requestId: string, day: { date?: string }): Promise<ActionSubject> {
  const result = await client.invoke(caller, source.parts.create!, { name, request_id: requestId, ...day }) as WorkItemCreateResult;
  if (result?.subject?.kind !== source.kind || typeof result.subject.id !== "string") {
    throw mainlineErrors.owner_answer_invalid("Invalid subject from item provider", { key: "workbench.mainline.error.owner-answer-invalid" });
  }
  return result.subject;
}

export function taskBelongsToItem(task: { subject: ActionSubject; serves: readonly ActionSubject[] }, itemId: string, subjects: ReadonlySet<string>): boolean {
  const explicit = task.serves.filter(s => s.kind === WORK_ITEM_KIND);
  if (explicit.length) return explicit.some(s => s.id === itemId);
  return subjects.has(subjectKey(task.subject)) || task.serves.some(served => subjects.has(subjectKey(served)));
}

/** A plugin that takes longer holds nothing else up: the page draws its cards with the same patience. */
const SAYS_WITHIN_MS = 3_000;
/**
 * Which of these matters are objects their own plugin calls done: the state it declares stands on the ring's `done` family. `unread`: it did not
 * answer, or not in time, so whether they are is not known.
 */
export async function calledDone(caller: ActionCallContext, client: ActionClient, ports: MainlineItemPorts, items: readonly WorkItem[], directory?: readonly ActionView[]): Promise<{ readonly done: ReadonlySet<string>; readonly unread: ReadonlySet<string> }> {
  const bound = items.flatMap(({ item_id, source }) => source ? [{ item_id, source }] : []), done = new Set<string>(), unread = new Set<string>();
  if (!bound.length) return { done, unread };
  const [declarations, views] = await Promise.all([ports.declarations(caller), directory ?? client.discover(caller)]), limit = AbortSignal.any([AbortSignal.timeout(SAYS_WITHIN_MS), ...(caller.signal ? [caller.signal] : [])]);
  await Promise.all([...new Set(bound.map(({ source }) => source.kind))].map(async kind => {
    const declared = declarations.find(object => object.kind === kind), status = declared?.status;
    const view = status && views.find(one => one.availability.available && one.provider.provider_id === declared.provider_id && isPresentationValuesAction(one.action) && one.action.subject_kinds.includes(kind));
    if (!status || !view) return;
    const subjects = bound.flatMap(({ source }) => source.kind === kind ? [source] : []);
    try {
      const { items: read } = await untilCancelled(limit, signal => client.invoke({ ...caller, query_only: true, signal }, referenceOf(view), { subjects, fields: [status.field] })) as PresentationValues;
      for (const { subject, state, values } of read) {
        const raw = values?.[status.field], ring = state === "ok" && typeof raw === "string" && Object.hasOwn(status.map, raw) ? status.map[raw]!.ring : undefined;
        if (ring && STATE_RING_FAMILIES.some(family => family.key === "done" && family.states.some(state => state === ring))) for (const one of bound) if (subjectKey(one.source) === subjectKey(subject)) done.add(one.item_id);
      }
    } catch { caller.signal?.throwIfAborted(); for (const one of bound) if (one.source.kind === kind) unread.add(one.item_id); }
  }));
  return { done, unread };
}

/** The orders as they stand now, with what plugins say of the matters in them. */
async function ordersAsOf(caller: ActionCallContext, client: ActionClient, ports: MainlineItemPorts, { orders, items }: Pick<Mainline, "orders" | "items">, directory: readonly ActionView[]): Promise<Mainline["orders"]> {
  const within = new Set(orders.flatMap(({ first, then }) => [first, then])), { done, unread } = await calledDone(caller, client, ports, items.filter(item => within.has(item.item_id)), directory);
  return orders.flatMap(order => done.has(order.then) ? [] : [done.has(order.first) ? { ...order, first_done: true as const } : unread.has(order.first) && !order.first_done ? { ...order, first_unread: true as const } : order]);
}

export async function readMainline(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, request: MainlineReadRequest,
  taskTable?: (directory: readonly ActionView[]) => Promise<{ tasks: Array<{ subject: ActionSubject; serves: ActionSubject[]; waiting: boolean; running: boolean }> }>): Promise<MainlineReadResult> {
  const directory = await client.discover(caller);
  const [stored, held] = withMainlineStore(ports, caller, store => {
    const read = store.read();
    const holds = request.counts ? new Map(read.items.map(item => [item.item_id, store.held(item.item_id)])) : new Map<string, ActionSubject[]>();
    return [read, holds] as const;
  });
  // Only who puts the line in order needs it: a read for a revision or a name waits for no plugin.
  const mainline = request.counts ? { ...stored, orders: await ordersAsOf(caller, client, ports, stored, directory) } : stored, sources = await itemSources(caller, client, ports, directory);
  const listed: MainlineItemSource[] = sources.map(source => ({ kind: source.kind, owner: source.owner, create: !!source.parts.create, next: !!source.parts.next,
    complete: !!source.parts.complete, ...(source.date ? { date: source.date } : {}) }));
  if (!request.counts || !taskTable) return { mainline, sources: listed };
  const [{ tasks }, theirs] = await Promise.all([taskTable(directory), belongingTo(caller, client, mainline.items.map(item => item.item_id), directory)]);
  for (const { item_id, subjects } of theirs.groups) held.set(item_id, [...held.get(item_id) ?? [], ...subjects]);
  return { mainline, sources: listed, counts: countsOf(mainline, held, tasks) };
}

function countsOf(mainline: Mainline, held: ReadonlyMap<string, ActionSubject[]>, tasks: Array<{ subject: ActionSubject; serves: ActionSubject[]; waiting: boolean; running: boolean }>): MainlineCounts {
  const counts: MainlineCounts = { items: {}, groups: {} };
  const open = new Set(mainline.groups.flatMap(g => g.items.map(i => i.item_id)));
  const owners = new Map<string, string | null>(), within = new Map<string, { subject: ActionSubject; item_id: string | null }>();
  for (const item of mainline.items) {
    const contents = [...(held.get(item.item_id) ?? []), ...(item.source ? [item.source] : [])], inside = new Set(contents.map(subjectKey));
    if (open.has(item.item_id)) for (const subject of contents) {
      const key = subjectKey(subject), before = within.get(key);
      within.set(key, { subject, item_id: before && before.item_id !== item.item_id ? null : item.item_id });
    }
    const mine = tasks.filter(task => taskBelongsToItem(task, item.item_id, inside));
    if (open.has(item.item_id)) for (const task of mine) {
      const key = subjectKey(task.subject);
      owners.set(key, owners.has(key) ? null : item.item_id);
    }
    counts.items[item.item_id] = { waiting: mine.filter(task => task.waiting).length, running: mine.filter(task => task.running).length };
  }
  for (const group of mainline.groups) {
    counts.groups[group.group_id] = group.items.reduce((sum, entry) => ({ waiting: sum.waiting + (counts.items[entry.item_id]?.waiting ?? 0),
      running: sum.running + (counts.items[entry.item_id]?.running ?? 0) }), { waiting: 0, running: 0 });
  }
  const only = [...within.values()].flatMap(({ subject, item_id }) => item_id ? [{ subject, item_id }] : []);
  if (only.length) counts.subject_items = only;
  if (owners.size) counts.task_items = tasks.flatMap(task => {
    const item_id = owners.get(subjectKey(task.subject));
    return item_id ? [{ subject: task.subject, item_id }] : [];
  });
  return counts;
}

export async function readItemSubject(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, request: SubjectContextRequest): Promise<ActionSubjectContext> {
  const current = withMainlineStore(ports, caller, store => store.itemWithRevision(request.subject_id));
  if (!current) throw missing();
  const { item } = current;
  const source = item.source && await readable(caller, client, item.source);
  const revision = source ? JSON.stringify([current.revision, source.revision]) : current.revision;
  return subjectContextPage({ subject: asTarget(item.item_id), revision, title: source?.title ?? item.name!, content: "" }, request, caller);
}

export async function readContents(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, request: MainlineContentsRequest): Promise<MainlineContentsResult> {
  const [item, page] = withMainlineStore(ports, caller, store => {
    const found = store.item(request.item_id);
    if (!found) throw missing();
    return [found, store.heldPage(found.item_id, request, pageCaller(caller))] as const;
  });
  const related: MainlineContentsResult["related"] = [], issues: MainlineIssue[] = [];
  const directory = request.cursor == null ? await client.discover(caller) : undefined;
  const part = directory && item.source ? (await itemSources(caller, client, ports, directory)).find(source => source.kind === item.source!.kind)?.parts.related : undefined;
  if (part) {
    try { related.push({ source: part, subjects: ((await client.invoke({ ...caller, query_only: true }, part, { subject: item.source }) as WorkItemRelatedResult).subjects) }); }
    catch (error) { caller.signal?.throwIfAborted(); issues.push({ source: part, title: part.capability_id, code: codeOf(error) }); }
  }
  if (directory) {
    const theirs = await belongingTo(caller, client, [item.item_id], directory);
    related.push(...theirs.groups.map(({ source, subjects }) => ({ source, subjects }))); issues.push(...theirs.issues);
  }
  return { ...page, related, issues };
}

/** What owners say belongs to these items themselves, in a relation they keep (a conversation opened in one): each owner is asked once for all of them. */
async function belongingTo(caller: ActionCallContext, client: ActionClient, itemIds: string[], directory: readonly ActionView[]) {
  const owners = itemIds.length ? directory.filter(view => view.availability.available && isItemBelongingAction(view)) : [], issues: MainlineIssue[] = [], asked = new Set(itemIds);
  const groups = await Promise.all(owners.map(async view => {
    const source = actionReferenceOf(view);
    try { return (await client.invoke({ ...caller, query_only: true }, source, { item_ids: itemIds }) as WorkItemBelongingResult).items.map(one => ({ source, ...one })); }
    catch (error) { caller.signal?.throwIfAborted(); issues.push({ source, title: view.action.title, code: codeOf(error) }); return []; }
  }));
  return { groups: groups.flat().filter(group => asked.has(group.item_id) && group.subjects.length), issues };
}

const madeChange = ({ groups }: Mainline, item_id: string, held: ActionSubject[]): MainlineChange =>
  ({ of: "made", item_id, group_id: groups.find(group => group.items.some(entry => entry.item_id === item_id))!.group_id, held });

export async function createItem(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, request: MainlineItemCreateRequest): Promise<MainlineItemResult> {
  const given = [request.name, request.from, request.create_as].filter(value => value !== undefined).length;
  if (given !== 1) throw new ActionError("actions.input_invalid", "Item creation requires exactly one source", { text_key: "workbench.mainline.error.create-input-invalid" });
  let source: ActionSubject | undefined;
  if (request.from) {
    const directory = await client.discover(caller);
    sourceOf(await itemSources(caller, client, ports, directory), request.from.kind);
    source = (await readable(caller, client, request.from, directory)).subject;
  } else if (request.create_as) {
    const { kind, name, date } = request.create_as, from = sourceOf(await itemSources(caller, client, ports), kind, "create"), day = sourceDay(from, date);
    // Taking the item back would leave the object its plugin made: an Agent asks for that by itself (`mainline.items.convert`).
    if (caller.audience === "agent") throw new ActionError("actions.input_invalid", "An Agent creates the item by name first, then makes it that kind with mainline.items.convert", { text_key: "common.error.invalid" });
    nonblankName(name);
    source = await makeSource(caller, client, from, name, sourceRequestId(caller, request.request_id, kind, ["name", name, ...(date ? [date] : [])]), day);
  }
  await caller.beforeEffect();
  return withMainlineStore(ports, caller, store => {
    const { item, created } = source ? store.createFromSource(source, request.group_id) : store.createLight(request.name!, request.group_id), mainline = store.read();
    return { mainline, item, ...(created ? { undo: [madeChange(mainline, item.item_id, [])] } : {}) };
  });
}

export async function convertItem(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, request: MainlineItemConvertRequest): Promise<MainlineItemResult> {
  const source = sourceOf(await itemSources(caller, client, ports), request.kind, "create");
  const back = await rebound(caller, client, ports, request);
  if (back) return back;
  const day = sourceDay(source, request.date);
  await caller.beforeEffect();
  const attempt = withMainlineStore(ports, caller, store => store.beginConversion(request.item_id, {
    kind: request.kind, provider_id: source.provider_id, request_id: sourceRequestId(caller, "convert", request.kind, ["item", request.item_id]),
  }));
  try {
    const { request: { name, request_id }, previous } = attempt;
    const subject = await makeSource(caller, client, source, name, request_id, day).catch(async error => {
      const kind = error instanceof ActionError ? error.kind ?? platformErrorKind(error.code) : undefined;
      if (previous !== undefined && (kind === "invalid" || kind === "forbidden")) {
        await caller.beforeEffect();
        withMainlineStore(ports, caller, store => store.refuseConversion(request.item_id, previous));
      }
      throw error;
    });
    await caller.beforeEffect();
    return withMainlineStore(ports, caller, store => ({ mainline: store.read(), item: store.convert(request.item_id, subject, name) }));
  } finally { attempt.release(); }
}

/** An item turned back before finds the object it was, while that can still be read and is no other item. */
async function rebound(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, request: MainlineItemConvertRequest): Promise<MainlineItemResult | undefined> {
  const [before, name] = withMainlineStore(ports, caller, store => [store.detachedFrom(request.item_id, request.kind), store.item(request.item_id)?.name] as const);
  if (!before || name === undefined) return undefined;
  try { await readable(caller, client, before); }
  catch (error) { if (error instanceof ActionError && error.code === "mainline.subject_unreadable") return undefined; throw error; }
  await caller.beforeEffect();
  return withMainlineStore(ports, caller, store => store.itemOf(before) ? undefined : { item: store.convert(request.item_id, before, name), mainline: store.read() });
}

export async function detachItem(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, request: MainlineItemDetachRequest): Promise<MainlineItemResult> {
  const item = withMainlineStore(ports, caller, store => store.item(request.item_id));
  if (!item) throw missing();
  if (!item.source) throw new ActionError("actions.input_invalid", "Work item has no source", { text_key: "workbench.mainline.error.already-light" });
  const { source } = item, { title } = await readable(caller, client, source);
  await caller.beforeEffect();
  return withMainlineStore(ports, caller, store => {
    const { item, undo } = store.detach(request.item_id, source, title);
    return { item, mainline: store.read(), undo: [undo] };
  });
}

export const setFirst = (caller: ActionExecutionContext, ports: MainlineItemPorts, request: MainlineFirstRequest) =>
  arranged(caller, ports, store => store.setFirst(request.subject));

/** The object's own plugin marks it, under its own permission; the mainline keeps nothing of it. */
export async function completeObject(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, request: MainlineObjectCompleteRequest): Promise<MainlineObjectCompleteResult> {
  const { parts } = sourceOf(await itemSources(caller, client, ports), request.subject.kind, "complete");
  await caller.beforeEffect();
  const result = await client.invoke(caller, parts.complete!, { subject: request.subject, completed: request.completed }) as WorkItemCompleteResult;
  if (!result?.subject || subjectKey(result.subject) !== subjectKey(request.subject)) {
    throw mainlineErrors.owner_answer_invalid("Invalid subject from item provider", { key: "workbench.mainline.error.owner-answer-invalid" });
  }
  return { subject: request.subject };
}

const arranged = (caller: ActionExecutionContext, ports: MainlineItemPorts, change: (store: MainlineStore) => MainlineChange | undefined | void): Promise<MainlineResult> =>
  caller.beforeEffect().then(() => withMainlineStore(ports, caller, store => { const undo = change(store); return { mainline: store.read(), ...(undo ? { undo: [undo] } : {}) }; }));

/** Puts one write back. What a task is done for is its owner's to put back (`serves`), before anything here changes. */
export async function revertChanges(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, { changes }: MainlineRevertRequest,
  serves: (change: ChangeOf<"serves">) => Promise<void>): Promise<{ mainline: Mainline }> {
  const own = changes.filter(change => change.of !== "serves");
  for (const change of own) if (change.of === "made") {
    const { groups, issues } = await belongingTo(caller, client, [change.item_id], await client.discover(caller));
    if (issues.length || groups.length) throw mainlineErrors.conflict("Something was put in the item since", { key: "common.error.conflict" });
  }
  await caller.beforeEffect();
  withMainlineStore(ports, caller, store => { for (const change of own) if (change.of === "holds") store.checkHolds(change); });
  for (const change of changes) if (change.of === "serves") await serves(change);
  return withMainlineStore(ports, caller, store => { for (const change of own) store.revert(change); return { mainline: store.read() }; });
}

export const renameItem = (caller: ActionExecutionContext, ports: MainlineItemPorts, request: MainlineItemRenameRequest) =>
  arranged(caller, ports, store => store.rename(request.item_id, request.name));
export const moveItem = (caller: ActionExecutionContext, ports: MainlineItemPorts, request: MainlineItemMoveRequest) =>
  arranged(caller, ports, store => store.move(request.item_id, request.group_id, request.index, request.pinned));
export const completeItem = (caller: ActionExecutionContext, ports: MainlineItemPorts, request: MainlineItemCompleteRequest) =>
  arranged(caller, ports, store => store.complete(request.item_id, request.completed));
export const removeItem = async (caller: ActionExecutionContext, ports: MainlineItemPorts, request: MainlineItemRemoveRequest) =>
  ({ ...await arranged(caller, ports, store => store.remove(request.item_id)), removed_item_id: request.item_id });
export const restoreItem = (caller: ActionExecutionContext, ports: MainlineItemPorts, request: MainlineItemRemoveRequest) =>
  arranged(caller, ports, store => store.restore(request.item_id));
export const editGroups = (caller: ActionExecutionContext, ports: MainlineItemPorts, request: MainlineGroupEditRequest) =>
  arranged(caller, ports, store => {
    if (request.op !== "add" && !("group_id" in request && request.group_id)) {
      throw new ActionError("actions.input_invalid", "Group is required", { text_key: "workbench.mainline.error.group-required" });
    }
    if ((request.op === "add" || request.op === "rename") && !("name" in request && request.name)) {
      throw new ActionError("actions.input_invalid", "Group name is required", { text_key: "workbench.mainline.error.group-name-required" });
    }
    if (request.op === "move" && !("index" in request && Number.isInteger(request.index))) {
      throw new ActionError("actions.input_invalid", "Group destination is required", { text_key: "workbench.mainline.error.group-index-required" });
    }
    return store.editGroups(request);
  });
export const switchItem = (caller: ActionExecutionContext, ports: MainlineItemPorts, request: MainlineSwitchRequest) =>
  arranged(caller, ports, store => store.switchTo(request.item_id));

const targetsOf = (store: MainlineStore, subject: ActionSubject): PlacementRelationResult => ({ targets: store.holding(subject).map(asTarget) });
type HeldResult = PlacementRelationResult & { undo?: MainlineChange[] };
const heldResult = (store: MainlineStore, subject: ActionSubject, undo: MainlineChange | undefined): HeldResult => ({ ...targetsOf(store, subject), ...(undo ? { undo: [undo] } : {}) });
function itemTarget(target: ActionSubject): string {
  if (target.kind !== WORK_ITEM_KIND) throw new ActionError("actions.input_invalid", "Destination must be a work item", { text_key: "workbench.mainline.error.item-target-only" });
  return target.id;
}

export const holdsList = (caller: ActionExecutionContext, ports: MainlineItemPorts, input: PlacementRelationSubjectInput) =>
  withMainlineStore(ports, caller, store => targetsOf(store, input.subject));
export async function holdsBind(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, input: PlacementRelationTargetInput): Promise<HeldResult> {
  const itemId = itemTarget(input.target), subject = (await readable(caller, client, input.subject)).subject;
  await caller.beforeEffect();
  return withMainlineStore(ports, caller, store => heldResult(store, subject, store.hold(itemId, subject)));
}
export async function holdsRelease(caller: ActionExecutionContext, ports: MainlineItemPorts, input: PlacementRelationTargetInput): Promise<HeldResult> {
  const itemId = itemTarget(input.target);
  await caller.beforeEffect();
  return withMainlineStore(ports, caller, store => heldResult(store, input.subject, store.release(itemId, input.subject)));
}
export const holdsCandidates = async (caller: ActionExecutionContext, ports: MainlineItemPorts, input: PlacementRelationSubjectInput & PageRequest): Promise<PlacementRelationCandidates> =>
  withMainlineStore(ports, caller, store => {
    const open = store.read().groups.flatMap(group => group.items.map(entry => entry.item_id));
    const holding = new Set(store.holding(input.subject));
    const ordered = [
      ...open.filter(id => holding.has(id)).map(id => ({ subject: asTarget(id), current: true })),
      ...open.filter(id => !holding.has(id)).map(id => ({ subject: asTarget(id), current: false })),
    ];
    const size = pageSize(input.page_size, 50);
    const cursor = pageCursor(["text", "integer"], pageCaller(caller), ["placement.candidates", input.subject.kind, input.subject.id]);
    const position = cursor.decode(input.cursor);
    let start = 0;
    if (position !== null) {
      const exact = ordered.findIndex(item => item.subject.id === position[0]);
      start = exact >= 0 ? exact + 1 : Math.min(Math.max(0, position[1] - 1), ordered.length);
    }
    const items = ordered.slice(start, start + size);
    const end = start + items.length;
    return { items, next_cursor: end < ordered.length && items.length > 0 ? cursor.encode(items[items.length - 1]!.subject.id, end) : null };
  });
export async function holdsCreate(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, input: PlacementRelationCreateInput): Promise<HeldResult> {
  const subject = (await readable(caller, client, input.subject)).subject;
  await caller.beforeEffect();
  return withMainlineStore(ports, caller, store => {
    const { item, created } = store.createLight(input.name, undefined, input.request_id === undefined ? undefined : JSON.stringify([subject.kind, subject.id, input.request_id])); store.hold(item.item_id, subject);
    const made = asTarget(item.item_id), rest = targetsOf(store, subject).targets.filter(target => target.id !== made.id);
    return { targets: [made, ...rest], ...(created ? { undo: [madeChange(store.read(), item.item_id, [{ kind: subject.kind, id: subject.id }])] } : {}) };
  });
}

export async function checkItemPlacement(caller: ActionExecutionContext, ports: MainlineItemPorts, subject: ActionSubject,
  item: { kind: "item" | "none"; item_id?: string }, visible: () => Promise<boolean>): Promise<void> {
  if (!await visible()) throw mainlineErrors.subject_unreadable("Task is unreadable", { key: "workbench.mainline.error.task-unreadable" });
  await caller.validate_permissions?.([MAINLINE_ARRANGE_PERMISSION]);
  if (item.item_id !== undefined) withMainlineStore(ports, caller, store => { store.checkHold(item.item_id!, subject); });
}

export async function placeInItem(caller: ActionExecutionContext, ports: MainlineItemPorts, subject: ActionSubject,
  item: { kind: "item" | "none"; item_id?: string }, visible: () => Promise<boolean>): Promise<{ items: ActionSubject[]; undo: MainlineChange | undefined }> {
  await checkItemPlacement(caller, ports, subject, item, visible);
  const required = [MAINLINE_ARRANGE_PERMISSION];
  await caller.beforeEffect();
  requireSynchronous(caller.assert_authority_current?.(undefined, required));
  return withMainlineStore(ports, caller, store => {
    const undo = store.placeOnly(item.item_id ?? null, subject);
    return { items: store.holding(subject).map(asTarget), undo };
  });
}

export interface ItemLineScope {
  item: WorkItem;
  declarations: readonly ItemDeclaration[];
  subjects: ReadonlySet<string>;
  held: readonly ActionSubject[];
  next?: { source: Required<ActionReference>; step: WorkItemNextStep };
  issues: MainlineIssue[];
}

export async function itemLineScope(caller: ActionCallContext, client: ActionClient, ports: MainlineItemPorts, itemId: string, directory: readonly ActionView[]): Promise<ItemLineScope> {
  const [item, held] = withMainlineStore(ports, caller, store => [store.item(itemId), store.item(itemId) ? store.held(itemId) : []] as const);
  if (!item) throw missing();
  const subjects = new Set([...held, ...(item.source ? [item.source] : [])].map(subjectKey)), issues: MainlineIssue[] = [];
  subjects.add(subjectKey({ kind: WORK_ITEM_KIND, id: item.item_id }));
  const declarations = await ports.declarations(caller);
  const source = item.source ? (await itemSources(caller, client, ports, directory, declarations)).find(candidate => candidate.kind === item.source!.kind) : undefined;
  const reader: ActionCallContext = { ...caller, query_only: true };
  const theirs = await belongingTo(caller, client, [itemId], directory);
  for (const group of theirs.groups) for (const subject of group.subjects) subjects.add(subjectKey(subject));
  issues.push(...theirs.issues);
  let next: ItemLineScope["next"];
  if (source?.parts.related) {
    try { for (const subject of (await client.invoke(reader, source.parts.related, { subject: item.source }) as WorkItemRelatedResult).subjects) subjects.add(subjectKey(subject)); }
    catch (error) { caller.signal?.throwIfAborted(); issues.push({ source: source.parts.related, title: source.parts.related.capability_id, code: codeOf(error) }); }
  }
  if (source?.parts.next) {
    try {
      const answer = (await client.invoke(reader, source.parts.next, { subjects: [item.source] }) as WorkItemNextResult).items.find(entry => subjectKey(entry.subject) === subjectKey(item.source!));
      if (answer?.next && answer.next.start && answer.next.start.action?.provider_id !== source.provider_id) {
        throw mainlineErrors.owner_answer_invalid("Next action must belong to the subject provider", { key: "workbench.mainline.error.next-owner-only" });
      }
      if (answer?.next) next = { source: source.parts.next, step: answer.next };
    } catch (error) { caller.signal?.throwIfAborted(); issues.push({ source: source.parts.next, title: source.parts.next.capability_id, code: codeOf(error) }); }
  }
  return { item, declarations, subjects, held, ...(next ? { next } : {}), issues };
}

/** Bound mainline item service over a Home directory without exposing MainlineStore. */
export function createMainlineService(ports: MainlineItemPorts) {
  return {
    ports,
    read: (caller: ActionExecutionContext, client: ActionClient, request: MainlineReadRequest,
      taskTable?: Parameters<typeof readMainline>[4]) => readMainline(caller, client, ports, request, taskTable),
    readSubject: (caller: ActionExecutionContext, client: ActionClient, request: SubjectContextRequest) => readItemSubject(caller, client, ports, request),
    readContents: (caller: ActionExecutionContext, client: ActionClient, request: MainlineContentsRequest) => readContents(caller, client, ports, request),
    create: (caller: ActionExecutionContext, client: ActionClient, request: MainlineItemCreateRequest) => createItem(caller, client, ports, request),
    convert: (caller: ActionExecutionContext, client: ActionClient, request: MainlineItemConvertRequest) => convertItem(caller, client, ports, request),
    detach: (caller: ActionExecutionContext, client: ActionClient, request: MainlineItemDetachRequest) => detachItem(caller, client, ports, request),
    setFirst: (caller: ActionExecutionContext, request: MainlineFirstRequest) => setFirst(caller, ports, request),
    completeObject: (caller: ActionExecutionContext, client: ActionClient, request: MainlineObjectCompleteRequest) => completeObject(caller, client, ports, request),
    rename: (caller: ActionExecutionContext, request: MainlineItemRenameRequest) => renameItem(caller, ports, request),
    move: (caller: ActionExecutionContext, request: MainlineItemMoveRequest) => moveItem(caller, ports, request),
    complete: (caller: ActionExecutionContext, request: MainlineItemCompleteRequest) => completeItem(caller, ports, request),
    remove: (caller: ActionExecutionContext, request: MainlineItemRemoveRequest) => removeItem(caller, ports, request),
    restore: (caller: ActionExecutionContext, request: MainlineItemRemoveRequest) => restoreItem(caller, ports, request),
    editGroups: (caller: ActionExecutionContext, request: MainlineGroupEditRequest) => editGroups(caller, ports, request),
    switchTo: (caller: ActionExecutionContext, request: MainlineSwitchRequest) => switchItem(caller, ports, request),
    holdsList: (caller: ActionExecutionContext, input: PlacementRelationSubjectInput) => holdsList(caller, ports, input),
    holdsBind: (caller: ActionExecutionContext, client: ActionClient, input: PlacementRelationTargetInput) => holdsBind(caller, client, ports, input),
    holdsRelease: (caller: ActionExecutionContext, input: PlacementRelationTargetInput) => holdsRelease(caller, ports, input),
    holdsCandidates: (caller: ActionExecutionContext, input: PlacementRelationSubjectInput & PageRequest) => holdsCandidates(caller, ports, input),
    holdsCreate: (caller: ActionExecutionContext, client: ActionClient, input: PlacementRelationCreateInput) => holdsCreate(caller, client, ports, input),
  };
}

export type MainlineService = ReturnType<typeof createMainlineService>;
