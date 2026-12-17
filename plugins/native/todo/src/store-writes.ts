import { liveMarks, mergeLine, mergeLines } from "@molis-ai/molis-work-plugin-sdk";
import { TODO_SUBJECT_KIND, type TodoItem, type TodoLink, type TodoSourceInput, type TodoStatus } from "./contract.js";
import { todoErrors } from "./error.js";
import { TodoStoreBase } from "./store-base.js";
import { EDITABLE, normalizeFields, normalizeOpen, normalizeSources } from "./store-normalize.js";
import { text } from "./store-support.js";
import { todoRequestKey, type TodoAccess, type TodoRead } from "./store-types.js";
import type { TodoCreateInput, TodoFields, TodoLinkChange, TodoLinkInput } from "./action-schema.js";
import { showsText } from "./visible-text.js";

/** The single-todo writes: each is one change on one todo, recorded in its history. */
export abstract class TodoStoreWrites extends TodoStoreBase {
  create(input: TodoCreateInput, access: TodoAccess, batchId: string | null = null): { item: TodoItem; change_id: string; replayed: boolean } {
    const requestKey = todoRequestKey(access, input.request_id);
    if (requestKey) {
      const seen = this.db.get("SELECT item_id FROM todo_requests WHERE request_id = ?", [requestKey]) as { item_id: string } | undefined;
      if (seen) {
        const change = this.db.get("SELECT change_id FROM todo_changes WHERE item_id = ? AND kind = 'create'", [seen.item_id]) as { change_id: string } | undefined;
        return { item: this.get(seen.item_id, access), change_id: change?.change_id ?? "", replayed: true };
      }
    }
    const at = this.now().toISOString();
    const fields = normalizeFields(input, null, access);
    const status = input.status ?? (fields.waiting ? "waiting" : "open");
    const sources = normalizeSources(input.sources, access, at);
    const item: TodoItem = {
      id: crypto.randomUUID(),
      title: fields.title ?? "",
      notes: fields.notes ?? "",
      status,
      due_date: fields.due_date ?? null,
      due_time: fields.due_time ?? null,
      planned_date: fields.planned_date ?? null,
      remind_at: fields.remind_at ?? null,
      reminder_acknowledged_at: null,
      important: fields.important ?? false,
      waiting: fields.waiting ?? null,
      sources,
      links: [],
      edited_fields: [],
      other_title: null,
      notes_marks: [],
      archived_at: null,
      completed_at: status === "done" ? at : null,
      created_at: at,
      updated_at: at,
      revision: 1,
    };
    if (!showsText(item.title)) throw todoErrors.invalid("A to-do needs a title", { key: "todo.error.title-empty" });
    if (item.due_time && !item.due_date) throw todoErrors.invalid("A due time requires a due date", { key: "todo.error.due-date-required" });
    const changeId = crypto.randomUUID();
    this.transaction(() => {
      this.insert(item);
      this.record({ change_id: changeId, item_id: item.id, batch_id: batchId, kind: "create", actor: access.actor, at, before: null,
        after: { title: item.title }, revision_after: 1 });
      if (requestKey) this.db.run("INSERT INTO todo_requests (request_id, item_id, created_at) VALUES (?, ?, ?)", [requestKey, item.id, at]);
    });
    return { item, change_id: changeId, replayed: false };
  }

  /**
   * `read` is what the caller read before editing (roadmap item 75): when the todo has moved on since, the title and notes merge with what
   * was written meanwhile instead of overwriting it. Without it the given fields land as given. Every other field lands on the current todo.
   */
  update(id: string, patch: TodoFields, access: TodoAccess, batchId: string | null = null, read?: TodoRead): { item: TodoItem; change_id: string | null } {
    let result!: { item: TodoItem; change_id: string | null };
    this.transaction(() => { result = this.applyUpdate(id, patch, access, batchId, read); });
    return result;
  }

  setStatus(id: string, status: TodoStatus, access: TodoAccess, batchId: string | null = null): { item: TodoItem; change_id: string | null } {
    let result!: { item: TodoItem; change_id: string | null };
    this.transaction(() => { result = this.applyStatus(id, status, access, batchId); });
    return result;
  }

  setArchived(id: string, archived: boolean, access: TodoAccess): { item: TodoItem; change_id: string | null } {
    let result!: { item: TodoItem; change_id: string | null };
    this.transaction(() => { result = this.applyArchive(id, archived, access, null); });
    return result;
  }

  /** Permanent: the item, its history and the request receipts that pointed at it are removed. */
  delete(id: string, access: TodoAccess): void {
    const current = this.get(id, access);
    this.transaction(() => {
      this.db.run("DELETE FROM todo_changes WHERE item_id = ?", [id]);
      this.db.run("DELETE FROM todo_requests WHERE item_id = ?", [id]);
      const removed = this.db.run("DELETE FROM todo_items WHERE id = ? AND revision = ?", [id, current.revision]);
      if (removed.changes !== 1) throw todoErrors.conflict("To-do revision changed before deletion", { key: "todo.error.changed" });
      this.overviewGone(current);
    });
  }

  link(id: string, change: TodoLinkChange, access: TodoAccess, batchId: string | null = null): { item: TodoItem; change_id: string } {
    const current = this.get(id, access);
    let links = [...current.links];
    let after: Record<string, unknown>;
    let before: Record<string, unknown>;
    if (change.add) {
      const link = this.normalizeLink(change.add, id, access);
      const duplicate = links.find(existing => existing.kind === link.kind && existing.subject.kind === link.subject.kind && existing.subject.id === link.subject.id);
      if (duplicate) throw todoErrors.invalid("Duplicate to-do link", { key: "todo.error.link-duplicate" });
      links.push(link);
      before = { link_removed: null };
      after = { link_added: link };
    } else {
      const link = links.find(existing => existing.link_id === change.remove_link_id);
      if (!link) throw todoErrors.not_found("To-do link not found", { key: "todo.error.link-not-found" });
      links = links.filter(existing => existing.link_id !== change.remove_link_id);
      before = { link_added: link };
      after = { link_removed: link.link_id };
    }
    const at = this.now().toISOString();
    const next: TodoItem = { ...current, links, updated_at: at, revision: current.revision + 1 };
    const changeId = crypto.randomUUID();
    this.transaction(() => {
      this.write(current, next);
      this.record({ change_id: changeId, item_id: id, batch_id: batchId, kind: "link", actor: access.actor, at, before, after, revision_after: next.revision });
    });
    return { item: next, change_id: changeId };
  }

  /** A further source for a todo that already exists (the same thing, seen again elsewhere). */
  addSource(id: string, source: TodoSourceInput, access: TodoAccess, batchId: string | null = null): { item: TodoItem; change_id: string } {
    const current = this.get(id, access);
    const at = this.now().toISOString();
    const [added] = normalizeSources([source], access, at);
    const next: TodoItem = { ...current, sources: [...current.sources, added!], updated_at: at, revision: current.revision + 1 };
    const changeId = crypto.randomUUID();
    this.transaction(() => {
      this.write(current, next);
      this.record({ change_id: changeId, item_id: id, batch_id: batchId, kind: "source", actor: access.actor, at, before: { source_removed: null }, after: { source_added: added }, revision_after: next.revision });
    });
    return { item: next, change_id: changeId };
  }

  protected applyUpdate(id: string, patch: TodoFields, access: TodoAccess, batchId: string | null, read?: TodoRead): { item: TodoItem; change_id: string | null } {
    const current = this.get(id, access);
    // Title and notes are whole text: written from an older reading, they merge with what changed since instead of dropping it.
    const stale = read !== undefined && read.revision !== current.revision;
    const title = typeof patch.title === "string"
      ? stale ? mergeLine({ base: read.title?.trim(), mine: patch.title.trim(), theirs: current.title }) : { text: patch.title, other: null }
      : { text: current.title, other: current.other_title };
    const notes = typeof patch.notes === "string" && stale ? mergeLines({ base: read.notes, mine: patch.notes, theirs: current.notes }) : null;
    const merged: TodoFields = { ...patch, ...(typeof patch.title === "string" ? { title: title.text } : {}), ...(notes ? { notes: notes.text } : {}) };
    let next: TodoItem = { ...current, ...normalizeFields(merged, current, access) };
    if (!showsText(next.title)) throw todoErrors.invalid("A to-do needs a title", { key: "todo.error.title-empty" });
    if (next.due_time && !next.due_date) throw todoErrors.invalid("A due time requires a due date", { key: "todo.error.due-date-required" });
    next = { ...next, other_title: title.other, notes_marks: liveMarks(next.notes, [...current.notes_marks, ...(notes?.marks ?? [])]) };
    const before: Record<string, unknown> = {}, after: Record<string, unknown> = {};
    for (const field of [...EDITABLE, "other_title", "notes_marks"] as const) {
      if (JSON.stringify(current[field]) !== JSON.stringify(next[field])) { before[field] = current[field]; after[field] = next[field]; }
    }
    if (!Object.keys(after).length) return { item: current, change_id: null };
    // A new reminder time is a new reminder: the person has not seen it yet.
    if ("remind_at" in after) next = { ...next, reminder_acknowledged_at: null };
    const edited = access.actor === "user"
      ? [...new Set([...current.edited_fields, ...EDITABLE.filter(field => field in after)])]
      : current.edited_fields;
    const at = this.now().toISOString();
    const saved: TodoItem = { ...next, edited_fields: edited, updated_at: at, revision: current.revision + 1 };
    const changeId = crypto.randomUUID();
    this.write(current, saved);
    this.record({ change_id: changeId, item_id: id, batch_id: batchId, kind: "update", actor: access.actor, at, before, after, revision_after: saved.revision });
    return { item: saved, change_id: changeId };
  }

  protected applyStatus(id: string, status: TodoStatus, access: TodoAccess, batchId: string | null): { item: TodoItem; change_id: string | null } {
    const current = this.get(id, access);
    if (current.status === status) return { item: current, change_id: null };
    const at = this.now().toISOString();
    const closed = status === "done" || status === "cancelled";
    const next: TodoItem = { ...current, status, completed_at: status === "done" ? at : null,
      archived_at: closed ? current.archived_at : null, updated_at: at, revision: current.revision + 1 };
    const changeId = crypto.randomUUID();
    this.write(current, next);
    this.record({ change_id: changeId, item_id: id, batch_id: batchId, kind: "status", actor: access.actor, at,
      before: { status: current.status, completed_at: current.completed_at, archived_at: current.archived_at },
      after: { status, completed_at: next.completed_at, archived_at: next.archived_at }, revision_after: next.revision });
    return { item: next, change_id: changeId };
  }

  protected applyArchive(id: string, archived: boolean, access: TodoAccess, batchId: string | null): { item: TodoItem; change_id: string | null } {
    const current = this.get(id, access);
    if ((current.archived_at !== null) === archived) return { item: current, change_id: null };
    if (archived && current.status !== "done" && current.status !== "cancelled") throw todoErrors.invalid("Cannot archive an active to-do",
      { key: "todo.error.archive-active", args: { title: current.title } });
    const at = this.now().toISOString();
    const next: TodoItem = { ...current, archived_at: archived ? at : null, updated_at: at, revision: current.revision + 1 };
    const changeId = crypto.randomUUID();
    this.write(current, next);
    this.record({ change_id: changeId, item_id: id, batch_id: batchId, kind: archived ? "archive" : "unarchive", actor: access.actor, at,
      before: { archived_at: current.archived_at }, after: { archived_at: next.archived_at }, revision_after: next.revision });
    return { item: next, change_id: changeId };
  }

  protected normalizeLink(input: TodoLinkInput, ownerId: string, access: TodoAccess): TodoLink {
    const subject = input.subject;
    if (!text(subject.kind, 80) || !text(subject.id, 200)) throw todoErrors.invalid("Invalid link subject", { key: "common.error.invalid" });
    const title = String(input.title ?? "").trim();
    if (!title) throw todoErrors.invalid("A link needs a title", { key: "todo.error.link-title-required" });
    if (input.kind === "todo") {
      if (subject.kind !== TODO_SUBJECT_KIND) throw todoErrors.invalid("A to-do link requires a to-do subject", { key: "todo.error.link-todo-required" });
      if (subject.id === ownerId) throw todoErrors.invalid("A to-do cannot link to itself", { key: "todo.error.link-self" });
      this.get(subject.id, access);
    }
    const relation = input.kind === "todo" ? input.relation ?? "related" : null;
    const outcome = input.kind === "outcome" ? input.outcome ?? "draft" : null;
    return { link_id: crypto.randomUUID(), kind: input.kind, subject: { kind: subject.kind, id: subject.id }, title, relation, outcome,
      open: normalizeOpen(input.open), added_at: this.now().toISOString() };
  }
}
