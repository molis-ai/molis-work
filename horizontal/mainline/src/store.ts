import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { ActionError, type ActionSubject, type WorkItemCreateInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { WORK_ITEM_KIND, mainlineErrors, type Mainline, type MainlineGroup, type MainlineGroupDefault, type MainlineGroupEditRequest,
  type WorkItem } from "@molis-ai/molis-work-contracts/services/mainline";
import { homeTransaction, readSqliteKeysetPage, type HomeDatabaseResult, type HomeTables } from "@molis-ai/molis-work-storage";

// The mainline's own store (specs/work-mainline/contract-design.md §6): each person's work items in each project, how they are
// arranged and what each holds. Only names of light items, references and the arrangement are kept (MLN-12): never an object's title,
// state or body. Every query names the owner and the project, so another person's or another project's rows are never read.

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
`,
  // The work items of the project's mainline (specs/work-mainline §6): containers and references only; what they held stays with its owners.
  forgetProject: { id: "mainline", label: { key: "workbench.project-deletion.mainline" }, forget: (db, projectId) => purgeMainlineProject(db, projectId) } };

/** The project is deleted: its items, arrangements and what they hold go, whoever owns them. Inside the caller's transaction. */
function purgeMainlineProject(db: DatabaseSync, projectId: string): void {
  for (const table of ["mainline_holds", "mainline_arrangements", "mainline_items"]) db.prepare(`DELETE FROM ${table} WHERE project_id = ?`).run(projectId);
}

/** How the items are arranged, kept as one row: the groups in order, what was put away as done (newest first, with the group it left). */
interface Arrangement {
  groups: MainlineGroup[];
  completed: Array<{ item_id: string; from: string }>;
  current: string | null;
  recent: string[];
}
const DEFAULT_GROUPS: readonly MainlineGroupDefault[] = ["now", "next", "waiting"];
const fresh = (): Arrangement => ({ groups: DEFAULT_GROUPS.map(name => ({ group_id: name, default: name, items: [] })), completed: [], current: null, recent: [] });
const missing = () => mainlineErrors.item_missing("Mainline item not found", { key: "workbench.mainline.error.item-missing" });
// The Host holds the Home's exclusive writer lock (C-12). Only a live call blocks edits; a crash leaves its replay input, never a lock.
const conversionsInFlight = new Set<string>();
interface ConversionRequest extends WorkItemCreateInput { kind: string; provider_id: string }
const HELD_SELECT = "SELECT added_at, subject_kind, subject_id FROM mainline_holds WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?";
const HELD_ORDER = ["added_at", "subject_kind", "subject_id"];
const heldSubject = (row: Record<string, SQLOutputValue>): ActionSubject => ({ kind: String(row.subject_kind), id: String(row.subject_id) });

function placeInGroup(arrangement: Arrangement, itemId: string, groupId?: string): void {
  const group = groupId === undefined ? arrangement.groups[0] : arrangement.groups.find(candidate => candidate.group_id === groupId);
  if (!group) throw mainlineErrors.item_missing("Mainline group not found", { key: "workbench.mainline.error.group-missing" });
  group.items.push({ item_id: itemId, pinned: false });
}

interface ItemRow extends Record<string, SQLOutputValue> { item_id: string; name: string | null; source_kind: string | null; source_id: string | null; created_at: string }
const itemOf = (row: ItemRow): WorkItem => ({ item_id: row.item_id, ...(row.name !== null ? { name: row.name } : {}),
  ...(row.source_kind !== null ? { source: { kind: row.source_kind, id: row.source_id! } } : {}), created_at: row.created_at });

/** One person's mainline in one project. */
export class MainlineStore {
  constructor(private readonly db: DatabaseSync, private readonly actorId: string, private readonly projectId: string,
    private readonly now: () => string = () => new Date().toISOString()) {
    if (!actorId || !projectId) throw new ActionError("actions.scope_mismatch", "Mainline access requires a person in a project", { text_key: "common.error.forbidden" });
  }

  // ---- reading ----------------------------------------------------------------------------------------------------------------------

  private arrangement(): { revision: string; arrangement: Arrangement } {
    const row = this.db.prepare("SELECT revision, arrangement FROM mainline_arrangements WHERE owner_actor_id = ? AND project_id = ?")
      .get(this.actorId, this.projectId) as { revision: string; arrangement: string } | undefined;
    return row ? { revision: row.revision, arrangement: JSON.parse(row.arrangement) as Arrangement } : { revision: "0", arrangement: fresh() };
  }

  item(itemId: string): WorkItem | null {
    return this.itemWithRevision(itemId)?.item ?? null;
  }

  itemWithRevision(itemId: string): { item: WorkItem; revision: string } | null {
    const row = this.db.prepare("SELECT item_id, name, source_kind, source_id, created_at, revision FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?")
      .get(this.actorId, this.projectId, itemId) as (ItemRow & { revision: number }) | undefined;
    return row ? { item: itemOf(row), revision: String(row.revision) } : null;
  }

  /** The item an object became, if it became one. */
  itemOf(source: ActionSubject): WorkItem | null {
    const row = this.db.prepare("SELECT item_id, name, source_kind, source_id, created_at FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? AND source_kind = ? AND source_id = ?")
      .get(this.actorId, this.projectId, source.kind, source.id) as ItemRow | undefined;
    return row ? itemOf(row) : null;
  }

  /** The mainline as a reader gets it: the default three groups on a first read, nothing written. */
  read(): Mainline {
    const { revision, arrangement } = this.arrangement();
    const completed = arrangement.completed.map(entry => entry.item_id);
    const named = new Set([...arrangement.groups.flatMap(group => group.items.map(entry => entry.item_id)), ...completed]);
    const items = (this.db.prepare("SELECT item_id, name, source_kind, source_id, created_at FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? ORDER BY created_at, item_id")
      .all(this.actorId, this.projectId) as ItemRow[]).filter(row => named.has(row.item_id)).map(itemOf);
    return { revision, items, groups: arrangement.groups, completed, completed_total: arrangement.completed.length, current: arrangement.current, recent: arrangement.recent };
  }

  /** The objects an item holds, in the order they went in. */
  held(itemId: string): ActionSubject[] {
    if (!this.item(itemId)) throw missing();
    return this.db.prepare(`${HELD_SELECT} ORDER BY ${HELD_ORDER.join(", ")}`).all(this.actorId, this.projectId, itemId).map(heldSubject);
  }

  heldPage(itemId: string, request: PageRequest, reader: string) {
    const page = readSqliteKeysetPage(this.db, request, HELD_SELECT, [this.actorId, this.projectId, itemId], HELD_ORDER, reader, ["mainline.held", this.actorId, this.projectId, itemId]);
    return { held: page.items.map(heldSubject), next_cursor: page.next_cursor };
  }

  /** The items an object is in. */
  holding(subject: ActionSubject): string[] {
    return (this.db.prepare("SELECT item_id FROM mainline_holds WHERE owner_actor_id = ? AND project_id = ? AND subject_kind = ? AND subject_id = ? ORDER BY added_at, item_id")
      .all(this.actorId, this.projectId, subject.kind, subject.id) as Array<{ item_id: string }>).map(row => row.item_id);
  }

  // ---- writing ----------------------------------------------------------------------------------------------------------------------

  /** One write: the arrangement as it stands, changed and saved under a new revision; the last write wins (batch 113, no single-machine CAS). */
  private write<T>(change: (arrangement: Arrangement) => HomeDatabaseResult<T>): T {
    return homeTransaction(this.db, () => {
      const { revision, arrangement } = this.arrangement();
      const result = change(arrangement);
      this.saveArrangement(revision, arrangement);
      return result;
    });
  }

  private saveArrangement(revision: string, arrangement: Arrangement): void {
    const next = `${Number(revision.split(".")[0]) + 1}.${randomUUID()}`, at = this.now();
    this.db.prepare(`INSERT INTO mainline_arrangements (owner_actor_id, project_id, revision, arrangement, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (owner_actor_id, project_id) DO UPDATE SET revision = excluded.revision, arrangement = excluded.arrangement, updated_at = excluded.updated_at`)
      .run(this.actorId, this.projectId, next, JSON.stringify(arrangement), at);
  }

  private insert(item: WorkItem): void {
    this.db.prepare("INSERT INTO mainline_items (owner_actor_id, project_id, item_id, name, source_kind, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(this.actorId, this.projectId, item.item_id, item.name ?? null, item.source?.kind ?? null, item.source?.id ?? null, item.created_at);
  }

  /** A light item named so, at the end of the group (the first by default). */
  createLight(name: string, groupId?: string): WorkItem {
    const item: WorkItem = { item_id: randomUUID(), name: checkedName(name), created_at: this.now() };
    return this.write(arrangement => { placeInGroup(arrangement, item.item_id, groupId); this.insert(item); return item; });
  }

  private checkIdle(itemId: string): string {
    const key = JSON.stringify([this.db.location(), this.actorId, this.projectId, itemId]);
    if (conversionsInFlight.has(key)) throw mainlineErrors.conflict("Item conversion in progress", { key: "workbench.mainline.error.converting" }, { current: this.read() });
    return key;
  }

  /** Each kind can have one unanswered request. Never send its key with a new name or to a different installation. */
  beginConversion(itemId: string, target: Omit<ConversionRequest, "name">): { request: ConversionRequest; previous?: string | null; release(): void } {
    const key = this.checkIdle(itemId);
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

  /** Undo just this reservation when the first call was refused before it could create anything. */
  refuseConversion(itemId: string, previous: string | null): void {
    homeTransaction(this.db, () => {
      this.db.prepare("UPDATE mainline_items SET pending_conversions = ? WHERE owner_actor_id = ? AND project_id = ? AND item_id = ? AND source_kind IS NULL")
        .run(previous, this.actorId, this.projectId, itemId);
    });
  }

  /** An object made into an item; one it already became is given back, wherever it is. */
  createFromSource(source: ActionSubject, groupId?: string): { item: WorkItem; created: boolean } {
    if (source.kind === WORK_ITEM_KIND) throw new ActionError("actions.input_invalid", "Cannot convert a work item to a work item", { text_key: "workbench.mainline.error.nested-item-forbidden" });
    const existing = this.itemOf(source);
    if (existing) return { item: existing, created: false };
    const item: WorkItem = { item_id: randomUUID(), source: { kind: source.kind, id: source.id }, created_at: this.now() };
    return this.write(arrangement => {
      if (this.itemOf(source)) return { item: this.itemOf(source)!, created: false };
      placeInGroup(arrangement, item.item_id, groupId); this.insert(item);
      return { item, created: true };
    });
  }

  /** A light item becomes the object made for it: what it holds stays; its name is read from the source from now on. */
  convert(itemId: string, source: ActionSubject, originalName: string): WorkItem {
    return this.write(() => {
      if (this.itemOf(source)) throw mainlineErrors.conflict("Subject is already another work item", { key: "workbench.mainline.error.already-item" }, { current: this.read() });
      const result = this.db.prepare("UPDATE mainline_items SET name = NULL, pending_conversions = NULL, source_kind = ?, source_id = ?, revision = revision + 1 WHERE owner_actor_id = ? AND project_id = ? AND item_id = ? AND name = ?")
        .run(source.kind, source.id, this.actorId, this.projectId, itemId, originalName);
      if (!result.changes) throw this.item(itemId) ? mainlineErrors.conflict("Item changed during conversion", { key: "common.error.conflict" }, { current: this.read() }) : missing();
      return this.item(itemId)!;
    });
  }

  rename(itemId: string, name: string): void {
    homeTransaction(this.db, () => {
      const { revision, arrangement } = this.arrangement();
      const item = this.item(itemId);
      if (!item) throw missing();
      if (item.source) throw new ActionError("actions.input_invalid", "Source owns the item name", { text_key: "workbench.mainline.error.rename-at-source" });
      const next = checkedName(name);
      if (next === item.name) return;
      this.checkIdle(itemId);
      this.db.prepare("UPDATE mainline_items SET name = ?, revision = revision + 1 WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?")
        .run(next, this.actorId, this.projectId, itemId);
      this.saveArrangement(revision, arrangement);
    });
  }

  /** To `index` of the group among its own kind: a pinned item among the pinned ones, the others after them. */
  move(itemId: string, groupId: string, index: number, pinned?: boolean): void {
    this.write(arrangement => {
      const from = arrangement.groups.find(group => group.items.some(entry => entry.item_id === itemId));
      const to = arrangement.groups.find(group => group.group_id === groupId);
      if (!from) throw this.item(itemId) ? new ActionError("actions.input_invalid", "Cannot move a completed item", { text_key: "workbench.mainline.error.restore-first" }) : missing();
      if (!to) throw mainlineErrors.item_missing("Mainline group not found", { key: "workbench.mainline.error.group-missing" });
      const entry = from.items.splice(from.items.findIndex(candidate => candidate.item_id === itemId), 1)[0]!;
      const moved = { item_id: itemId, pinned: pinned ?? entry.pinned }, pins = to.items.filter(candidate => candidate.pinned).length;
      const at = moved.pinned ? Math.min(index, pins) : pins + Math.min(index, to.items.length - pins);
      to.items.splice(at, 0, moved);
    });
  }

  /** Put away as done, or back where it came from (its group, else the first). */
  complete(itemId: string, completed: boolean): void {
    homeTransaction(this.db, () => {
      const { revision, arrangement } = this.arrangement();
      const group = arrangement.groups.find(candidate => candidate.items.some(entry => entry.item_id === itemId));
      const done = arrangement.completed.findIndex(entry => entry.item_id === itemId);
      if (completed) {
        if (!group) return;
        group.items = group.items.filter(entry => entry.item_id !== itemId);
        arrangement.completed.unshift({ item_id: itemId, from: group.group_id });
        arrangement.recent = arrangement.recent.filter(id => id !== itemId);
        if (arrangement.current === itemId) arrangement.current = null;
      } else {
        if (done < 0) return;
        const [entry] = arrangement.completed.splice(done, 1);
        placeInGroup(arrangement, itemId, arrangement.groups.some(candidate => candidate.group_id === entry!.from) ? entry!.from : undefined);
      }
      this.saveArrangement(revision, arrangement);
    });
  }

  /** The container and what it holds go; the objects it held and its source object stay with their owners (MLN-10). */
  remove(itemId: string): void {
    this.write(arrangement => {
      if (!this.item(itemId)) throw missing();
      for (const group of arrangement.groups) group.items = group.items.filter(entry => entry.item_id !== itemId);
      arrangement.completed = arrangement.completed.filter(entry => entry.item_id !== itemId);
      arrangement.recent = arrangement.recent.filter(id => id !== itemId);
      if (arrangement.current === itemId) arrangement.current = null;
      this.db.prepare("DELETE FROM mainline_holds WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?").run(this.actorId, this.projectId, itemId);
      this.db.prepare("DELETE FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? AND item_id = ?").run(this.actorId, this.projectId, itemId);
    });
  }

  /** A group deleted gives its items to the group before it (else after it), none lost (MLN-04); the last group is never deleted. */
  editGroups(request: MainlineGroupEditRequest): void {
    this.write(arrangement => {
      const at = "group_id" in request ? arrangement.groups.findIndex(group => group.group_id === request.group_id) : -1;
      // Every edit but adding names its group: one without it (a misspelled `group_id` is dropped before here, batch 113 W1-b) is refused,
      // never taken as the last group.
      if (request.op !== "add" && at < 0) throw mainlineErrors.item_missing("Mainline group not found", { key: "workbench.mainline.error.group-missing" });
      if (request.op === "add") {
        arrangement.groups.splice(Math.min(request.index ?? arrangement.groups.length, arrangement.groups.length), 0, { group_id: randomUUID(), name: checkedName(request.name), items: [] });
      } else if (request.op === "rename") {
        arrangement.groups[at] = { ...arrangement.groups[at]!, name: checkedName(request.name) };
      } else if (request.op === "delete") {
        if (arrangement.groups.length === 1) throw new ActionError("actions.input_invalid", "Cannot remove the last group", { text_key: "workbench.mainline.error.last-group" });
        const [gone] = arrangement.groups.splice(at, 1), heir = arrangement.groups[Math.max(0, at - 1)]!;
        const pinnedFirst = (entries: MainlineGroup["items"]) => [...entries.filter(entry => entry.pinned), ...entries.filter(entry => !entry.pinned)];
        heir.items = pinnedFirst([...heir.items, ...gone!.items]);
        for (const entry of arrangement.completed) if (entry.from === gone!.group_id) entry.from = heir.group_id;
      } else {
        const [group] = arrangement.groups.splice(at, 1);
        arrangement.groups.splice(Math.min(request.index, arrangement.groups.length), 0, group!);
      }
    });
  }

  /** The current item, or none; the latest switched to first among the recent, at most three, none completed. */
  switchTo(itemId: string | null): void {
    this.write(arrangement => {
      if (itemId !== null) {
        if (!arrangement.groups.some(group => group.items.some(entry => entry.item_id === itemId))) {
          throw this.item(itemId) ? new ActionError("actions.input_invalid", "Cannot switch to a completed item", { text_key: "workbench.mainline.error.restore-first" }) : missing();
        }
        arrangement.recent = [itemId, ...arrangement.recent.filter(id => id !== itemId)];
      }
      arrangement.current = itemId;
    });
  }

  // ---- what an item holds (`holds`) ----------------------------------------------------------------------------------------------

  /** Put in; an object already in the item stays as it was. The arrangement is not touched, so its revision stays. */
  hold(itemId: string, subject: ActionSubject): void {
    homeTransaction(this.db, () => this.insertHold(itemId, subject));
  }

  /** Validate the destination before either the mainline or the task owner writes. */
  checkHold(itemId: string, subject: ActionSubject): void {
    if (subject.kind === WORK_ITEM_KIND) throw new ActionError("actions.input_invalid", "Cannot nest work items", { text_key: "workbench.mainline.error.nested-item-forbidden" });
    if (!this.item(itemId)) throw missing();
  }

  private insertHold(itemId: string, subject: ActionSubject): void {
    this.checkHold(itemId, subject);
    this.db.prepare(`INSERT INTO mainline_holds (owner_actor_id, project_id, item_id, subject_kind, subject_id, added_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (owner_actor_id, project_id, item_id, subject_kind, subject_id) DO NOTHING`)
      .run(this.actorId, this.projectId, itemId, subject.kind, subject.id, this.now());
  }

  /** Change the task's single placement in one transaction. A rejected destination leaves its existing holds intact. */
  placeOnly(itemId: string | null, subject: ActionSubject): ActionSubject[] {
    return homeTransaction(this.db, () => {
      if (itemId !== null) this.insertHold(itemId, subject);
      this.db.prepare("DELETE FROM mainline_holds WHERE owner_actor_id = ? AND project_id = ? AND subject_kind = ? AND subject_id = ? AND (? IS NULL OR item_id != ?)")
        .run(this.actorId, this.projectId, subject.kind, subject.id, itemId, itemId);
      return this.holding(subject).map(id => ({ kind: WORK_ITEM_KIND, id }));
    });
  }

  release(itemId: string, subject: ActionSubject): void {
    homeTransaction(this.db, () => {
      if (!this.item(itemId)) throw missing();
      this.db.prepare("DELETE FROM mainline_holds WHERE owner_actor_id = ? AND project_id = ? AND subject_kind = ? AND subject_id = ? AND item_id = ?")
        .run(this.actorId, this.projectId, subject.kind, subject.id, itemId);
    });
  }
}

export function nonblankName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new ActionError("actions.input_invalid", "Empty item or group name", { text_key: "workbench.mainline.error.name-required" });
  return trimmed;
}

function checkedName(name: string): string {
  const trimmed = nonblankName(name);
  return trimmed;
}
