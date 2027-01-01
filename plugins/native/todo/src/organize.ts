import { createHash } from "node:crypto";
import { ActionError, actionAvailabilityForCaller, actionErrorFromAvailability, bindActionHandler, defineSubjectContextAction, sameCarriedRecord, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema, type InferActionInput, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import { ONBOARDING_DRAFT_GET_INPUT_SCHEMA, ONBOARDING_DRAFT_GET_RESULT_SCHEMA, ONBOARDING_DRAFT_INPUT_SCHEMA, ONBOARDING_DRAFT_KEEP_INPUT_SCHEMA, ONBOARDING_DRAFT_KEEP_RESULT_SCHEMA, ONBOARDING_DRAFT_RESULT_SCHEMA, type OnboardingDraftBatch, type OnboardingDraftCandidate } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { TextArg, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { actionErrorKind, arraySchema as array, createActionDefinition, nullableSchema as nullable, objectSchema as object, subjectContextPage, type ActionShape, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiIntlLocale, activeUiLocale, format, listArg, tryUiText, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { choices, cursorKey, date, decision, finishPage, id, isTodoDate, localDate, materialInput, open, pageFields, pageOutput, pageSize, subject, text, time, todoErrors, todoModelRequired, type TodoCandidateDecision, type TodoRevertInput } from "./action-schema.js";
import { TODO_PLUGIN_ID, TODO_SUBJECT_KIND, todoSourceRef, type TodoBatch, type TodoBatchMaterial, type TodoBatchNoteEntry, type TodoCandidate, type TodoItem, type TodoMaterialFailure, type TodoRawReply, type TodoSourceInput } from "./contract.js";
import { TODO_ORGANIZE_REPLY_SCHEMA, replyFlags, type TodoModelCall, type TodoOrganizeReply } from "./date-reading.js";
import { organizeCandidates, organizeCalls, organizePrompt, type TodoCandidateDraft, type TodoOrganizeMaterial } from "./organize-model.js";
import { TODO_BATCH_SUBJECT_KIND, actionFor, batchNoteRef, todoReplyLabel } from "./shared.js";
import { todoRequestKey, type TodoAccess, type TodoFields, type TodoSql, type TodoStore, type TodoStores } from "./store.js";

export type { TodoCandidateDecision } from "./action-schema.js";
export { TODO_BATCH_SUBJECT_KIND };

export interface TodoApplyResult {
  readonly batch: TodoBatch;
  readonly change_batch_id: string;
  readonly results: readonly { readonly candidate_id: string; readonly action: string; readonly item_id: string | null }[];
}

interface StoredMaterial extends TodoBatchMaterial { readonly source_key: string }
interface BatchRow { batch_id: string; origin: string; method: string; title: string; body_json: string; status: string; created_at: string; updated_at: string; revision: number; request_id?: string | null }
interface BatchBody { materials: StoredMaterial[]; candidates: TodoCandidate[]; reference_only: TodoBatch["reference_only"]; notes: string[]; note_entries?: TodoBatchNoteEntry[]; raw_replies?: TodoRawReply[] }
type TodoChangeField = NonNullable<TodoCandidate["existing"]>["protected"][number]["field"];

const BATCH_COLUMNS = ["origin", "method", "title", "body_json", "status", "created_at", "updated_at", "revision", "request_id"] as const;
// Remember the decision for this task in this source. Keep addresses out of the memory key.
function fingerprint({ existing, title, kind, owner, waiting, due_date, due_time, due_phrase }: Omit<TodoCandidateDraft, "ref">): string {
  if (existing) return existing.item_id;
  const target = [kind, owner.stated ? owner.value : null, waiting?.who, waiting?.what, waiting?.address];
  return createHash("sha256").update(JSON.stringify([target, title.trim(), due_date ?? due_phrase, due_time])).digest("hex");
}

const rank = { conflict: 5, update: 4, reopen: 3, maybe_done: 2, same: 1 };
function combine(first: TodoCandidateDraft, next: TodoCandidateDraft): TodoCandidateDraft {
  // A split call can repeat the same new task without seeing its source. Keep only the grounded draft.
  if (!first.existing && !next.existing && Boolean(first.evidence.length) !== Boolean(next.evidence.length)) return first.evidence.length ? first : next;
  const replace = first.existing && next.existing && rank[next.existing.relation] > rank[first.existing.relation];
  const [chosen, other] = replace ? [next, first] : [first, next];
  // A passage about the task cannot verify a different claim that it changed or was completed.
  return { ...chosen, ...(other.unverified ? { unverified: true } : {}),
    depends_on: [...chosen.depends_on, ...other.depends_on],
    evidence: [...chosen.evidence, ...other.evidence.filter(entry => !chosen.evidence.some(own => own.material === entry.material && own.excerpt === entry.excerpt))],
    uncertain: [...new Set([...chosen.uncertain, ...other.uncertain])] };
}

const preselected = (candidate: Pick<TodoCandidateDraft, "kind" | "existing" | "unverified">) =>
  candidate.kind !== "suggestion" && candidate.existing?.relation !== "conflict" && !candidate.unverified;
const stripMaterial = ({ source_key: _key, ...rest }: StoredMaterial): TodoBatchMaterial => rest;
const keptReplies = (replies?: readonly TodoRawReply[]) =>
  replies?.length ? { raw_replies: replies, ...(replies.some(reply => reply.truncated) ? { truncated: true as const } : {}) } : {};

/** A material's identity across imports: its owner's object when known, else the full pasted text. */
export function materialSourceKey(material: Pick<TodoOrganizeMaterial, "subject" | "text">): string {
  return material.subject ? JSON.stringify([material.subject.kind, material.subject.id]) : createHash("sha256").update(material.text).digest("hex");
}

function formatBatchNote(entry: TodoBatchNoteEntry): string {
  const ref = batchNoteRef(entry, entry.kind === "material_unreadable" ? (tryUiText("todo.batch.material-fallback", { n: entry.index }) ?? `Material ${entry.index}`) : undefined);
  const args = Object.fromEntries((ref.args ?? []).map(arg => [arg.name, "number" in arg ? arg.number : "text" in arg ? arg.text : ""]));
  switch (ref.key) {
    case "todo.batch.note.ignored-again": return tryUiText("todo.batch.note.ignored-again", args) ?? `${args.count} previously ignored items were omitted`;
    case "todo.batch.note.handled-again": return tryUiText("todo.batch.note.handled-again", args) ?? `${args.count} items already in your to-dos were omitted`;
    case "todo.batch.note.unread-replies": return tryUiText("todo.batch.note.unread-replies", args) ?? `${args.count} replies could not be structured into items and are kept below`;
    case "todo.batch.note.material-failed-note": return tryUiText("todo.batch.note.material-failed-note", args) ?? `Could not read “${args.title}”: ${args.note}`;
    case "todo.batch.note.material-failed": return tryUiText("todo.batch.note.material-failed", args) ?? `Could not read “${args.title}”`;
    case "todo.batch.note.material-truncated-note": return tryUiText("todo.batch.note.material-truncated-note", args) ?? `Only read part of “${args.title}”: ${args.note}`;
    case "todo.batch.note.material-truncated": return tryUiText("todo.batch.note.material-truncated", args) ?? `Only read part of “${args.title}”`;
    default: return ref.key;
  }
}

function currentExisting(existing: NonNullable<TodoCandidate["existing"]>, item: TodoItem): NonNullable<TodoCandidate["existing"]> {
  const edited: readonly string[] = item.edited_fields;
  const held = existing.protected.filter(entry => item[entry.field] !== entry.value);
  const changes: Partial<Record<TodoChangeField, string | null>> = {};
  for (const [field, value] of Object.entries(existing.changes) as [TodoChangeField, string | null][]) {
    if (item[field] === value) continue;
    if (!edited.includes(field)) changes[field] = value;
    else if (!held.some(entry => entry.field === field)) held.push({ field, value });
  }
  const relation = existing.relation === "update" && !Object.keys(changes).length ? (held.length ? "conflict" : "same") : existing.relation;
  return { ...existing, relation, changes, protected: held };
}

function settled(existing: NonNullable<TodoCandidate["existing"]>, action: TodoCandidateDecision["action"], taken: readonly string[]): NonNullable<TodoCandidate["existing"]> {
  const writes = action === "update" || action === "reopen";
  const accepted = writes ? existing.protected.filter(entry => taken.includes(entry.field)) : [];
  const changes = writes ? { ...existing.changes, ...Object.fromEntries(accepted.map(entry => [entry.field, entry.value])) } : {};
  const held = existing.protected.filter(entry => !accepted.includes(entry));
  const asked = existing.relation === "update" || existing.relation === "conflict";
  return { ...existing, relation: !asked ? existing.relation : Object.keys(changes).length ? "update" : held.length ? "conflict" : "same", changes, protected: held };
}

const batchRecord = (row: BatchRow): PlacementRecord => Object.fromEntries(BATCH_COLUMNS.map(column => [column, row[column] ?? null]));
const decodeBody = (row: BatchRow): BatchBody => {
  try { return JSON.parse(row.body_json) as BatchBody; }
  catch { throw new Error(`Cannot decode todo_batches.body_json for batch ${row.batch_id}`); }
};
const rowToBatch = (row: BatchRow, body: BatchBody): TodoBatch => ({
  batch_id: row.batch_id, title: row.title, origin: row.origin as TodoBatch["origin"], method: row.method,
  materials: body.materials.map(stripMaterial), candidates: body.candidates, reference_only: body.reference_only,
  notes: body.note_entries ? body.note_entries.map(formatBatchNote) : body.notes,
  ...(body.note_entries ? { note_entries: body.note_entries } : {}), ...keptReplies(body.raw_replies),
  status: row.status as TodoBatch["status"], created_at: row.created_at, updated_at: row.updated_at, revision: row.revision,
});

function carriedBatch(record: PlacementRecord): BatchRow {
  const keys = Object.keys(record).sort(), expected = [...BATCH_COLUMNS].sort();
  const invalid = () => todoErrors.invalid("Invalid to-do batch placement record", { key: "common.error.invalid" });
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) throw invalid();
  const row = { batch_id: "carried", ...record } as BatchRow;
  if (!["assistant", "onboarding", "manual"].includes(row.origin) || typeof row.method !== "string" || row.method.length > 200 || typeof row.title !== "string"
    || !["open", "done"].includes(row.status) || typeof row.created_at !== "string" || typeof row.updated_at !== "string"
    || !Number.isSafeInteger(row.revision) || row.revision < 1 || (row.request_id !== null && typeof row.request_id !== "string") || typeof row.body_json !== "string") throw invalid();
  let body: BatchBody;
  try { body = JSON.parse(row.body_json) as BatchBody; } catch { throw invalid(); }
  // R8 single-batch placement transfer safety bound.
  if (!body || !Array.isArray(body.materials) || !Array.isArray(body.candidates) || !Array.isArray(body.notes) || body.candidates.length > 2000) throw invalid();
  if (body.candidates.some(candidate => candidate?.decision?.item_id)) throw todoErrors.conflict("Cannot transfer a batch with adopted candidates", { key: "todo.error.batch-already-used" });
  return { ...row, body_json: JSON.stringify({ ...body, candidates: body.candidates.map(candidate => candidate.existing ? { ...candidate, existing: null, selected: preselected(candidate) } : candidate) }) };
}

/** Organizing results beside the todos: each batch holds candidates until decided, plus memory of handled/ignored sources. */
export class TodoOrganizer {
  private readonly db: TodoSql;
  constructor(private readonly store: TodoStore) { this.db = store.database(); }

  list(access: TodoAccess, status: "open" | "all" = "open", request: PageRequest = {}): Page<TodoBatch> {
    const cursor = cursorKey(request, 2), size = pageSize(request);
    const rows = this.db.all(`SELECT * FROM todo_batches
      WHERE (? = 'all' OR status = 'open' OR EXISTS (
          SELECT 1 FROM json_each(todo_batches.body_json, '$.candidates') AS candidate
          WHERE candidate.value ->> '$.decision.action' = 'added'
            AND candidate.value ->> '$.decision.item_id' IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM todo_items WHERE id = candidate.value ->> '$.decision.item_id')
        ))
      ${cursor ? "AND (created_at, batch_id) < (?, ?)" : ""}
      ORDER BY created_at DESC, batch_id DESC LIMIT ?`, [status, ...(cursor ?? []), size + 1]) as unknown as BatchRow[];
    return finishPage(rows, size, row => [row.created_at, row.batch_id], row => this.live(row, access));
  }

  get(id: string, access: TodoAccess): TodoBatch { return this.live(this.visibleRow(id), access); }
  private visibleRow(id: string): BatchRow {
    const row = this.db.get("SELECT * FROM todo_batches WHERE batch_id = ?", [id]) as BatchRow | undefined;
    if (!row) throw todoErrors.not_found("To-do batch not found", { key: "todo.error.batch-not-found" });
    return row;
  }
  private afterUndo(candidate: TodoCandidate): TodoCandidate {
    const added = candidate.decision?.action === "added" ? candidate.decision.item_id : null;
    return added && !this.db.get("SELECT 1 FROM todo_items WHERE id = ?", [added]) ? { ...candidate, decision: null } : candidate;
  }
  private live(row: BatchRow, access: TodoAccess): TodoBatch {
    const body = decodeBody(row);
    const candidates = body.candidates.map(candidate => this.afterUndo(candidate));
    const reopened = candidates.some((candidate, index) => candidate !== body.candidates[index]);
    return { ...rowToBatch(row, body), candidates: candidates.map(candidate => this.asOfNow(candidate, access)),
      status: reopened ? "open" : row.status as TodoBatch["status"] };
  }
  private asOfNow(candidate: TodoCandidate, access: TodoAccess, visibleItems?: ReadonlyMap<string, TodoItem>): TodoCandidate {
    if (candidate.decision || !candidate.existing) return candidate;
    let item: TodoItem | undefined;
    try { item = visibleItems ? visibleItems.get(candidate.existing.item_id) : this.store.get(candidate.existing.item_id, access); }
    catch (error) { if (error instanceof ActionError && error.code === "todo.not_found") return candidate; throw error; }
    if (!item) return candidate;
    const existing = currentExisting(candidate.existing, item);
    return { ...candidate, existing, selected: existing.relation === "conflict" ? false : candidate.selected };
  }

  byRequest(requestId: string, access: TodoAccess): TodoBatch | null {
    const key = todoRequestKey(access, requestId);
    const seen = key ? this.db.get("SELECT batch_id FROM todo_batches WHERE request_id = ?", [key]) as { batch_id: string } | undefined : undefined;
    return seen ? this.get(seen.batch_id, access) : null;
  }

  create(input: { title: string; origin: TodoBatch["origin"]; method: string; materials: readonly TodoOrganizeMaterial[]; candidates: readonly TodoCandidateDraft[];
    reference_only: TodoBatch["reference_only"]; raw_replies?: readonly TodoRawReply[]; request_id?: string }, access: TodoAccess): { batch: TodoBatch; replayed: boolean } {
    const requestKey = todoRequestKey(access, input.request_id);
    if (requestKey) {
      const seen = this.db.get("SELECT batch_id FROM todo_batches WHERE request_id = ?", [requestKey]) as { batch_id: string } | undefined;
      if (seen) return { batch: this.get(seen.batch_id, access), replayed: true };
    }
    const at = this.store.clock().toISOString();
    const materials: StoredMaterial[] = input.materials.map((material, index) => ({
      index: index + 1, title: material.title.trim(), subject: material.subject ?? null, open: material.open ?? null,
      received_at: material.received_at ?? null, read: material.read ?? "read", note: material.note ?? "", failure: material.failure ?? null,
      source_key: materialSourceKey(material),
    }));
    const visibleItems = new Map(this.store.list(access).map(item => [item.id, item]));
    const ignoredAgain = new Set<string>(), handledAgain = new Set<string>();
    // Recall each source before combining proposals. An ignored claim cannot decide what another source says.
    const taskOf = new Map<string, string>(), byTask = new Map<string, TodoCandidateDraft>(), ids = new Map<string, string>();
    const decisions = new Map<string, Map<string, string | null>>();
    const sourceKey = (entry: TodoCandidate["evidence"][number]) => materials[entry.material - 1]!.source_key;
    for (const key of new Set(input.candidates.flatMap(draft => draft.evidence.map(sourceKey)))) {
      const rows = this.db.all("SELECT fingerprint, item_id FROM todo_source_memory WHERE source_key = ?", [key]);
      // Null means ignored. An absent entry has no decision.
      decisions.set(key, new Map(rows.map(row => [row.fingerprint as string, row.item_id as string | null])));
    }
    for (const draft of input.candidates) {
      const print = fingerprint(draft);
      const remembered = (entry: TodoCandidate["evidence"][number]) => decisions.get(sourceKey(entry))!.get(print);
      const evidence = draft.evidence.filter(entry => remembered(entry) !== null);
      if (draft.evidence.length && !evidence.length) { ignoredAgain.add(print); continue; }
      const candidate = { ...draft, evidence };
      const target = draft.existing?.item_id ?? evidence.map(remembered).find(Boolean);
      const item = target ? visibleItems.get(target) : undefined;
      if (item && !candidate.existing) candidate.existing = { item_id: item.id, title: item.title, relation: "same", changes: {}, protected: [], reason: "" };
      // Archived targets were absent from the model input. Only a recorded adoption with the original passage counts.
      if (!target && evidence.length && evidence.every(entry => [...decisions.get(sourceKey(entry))!].some(([key, id]) => {
        const past = id === key && visibleItems.get(key);
        return past && past.archived_at && past.title === draft.title && past.waiting?.who === draft.waiting?.who &&
          past.sources.some(s => s.excerpt === entry.excerpt && (!s.subject || materialSourceKey({ subject: s.subject, text: s.excerpt }) === sourceKey(entry)));
      }))) { handledAgain.add(print); continue; }
      const task = candidate.existing?.item_id ?? print;
      taskOf.set(draft.ref, task);
      if (item && candidate.existing?.relation === "same" && !Object.keys(candidate.existing.changes).length &&
        evidence.every(entry => item.sources.some(source => source.subject
          ? materialSourceKey({ subject: source.subject, text: source.excerpt }) === sourceKey(entry)
          : remembered(entry) === item.id && source.excerpt === entry.excerpt))) {
        handledAgain.add(task); continue;
      }
      const first = byTask.get(task);
      if (!first) ids.set(task, crypto.randomUUID());
      byTask.set(task, first ? combine(first, candidate) : candidate);
    }
    const idOf = (ref: string) => ids.get(taskOf.get(ref)!);
    const candidates: TodoCandidate[] = [...byTask.values()].map(({ ref, ...rest }) => {
      const ownId = idOf(ref)!;
      const depends_on = [...new Set(rest.depends_on.map(idOf).filter((cid): cid is string => !!cid && cid !== ownId))];
      return { ...rest, candidate_id: ownId, depends_on, selected: preselected(rest), decision: null };
    });
    const unread = input.raw_replies?.filter(reply => !reply.truncated).length;
    const note_entries: TodoBatchNoteEntry[] = [
      ...(ignoredAgain.size ? [{ kind: "ignored_again" as const, count: ignoredAgain.size }] : []),
      ...(handledAgain.size ? [{ kind: "handled_again" as const, count: handledAgain.size }] : []),
      ...(unread ? [{ kind: "unread_replies" as const, count: unread }] : []),
      ...materials.filter((m): m is StoredMaterial & { read: "truncated" | "failed" } => m.read !== "read")
        .map(m => ({ kind: "material_unreadable" as const, index: m.index, title: m.title, read: m.read, note: m.note })),
    ];
    const batch: TodoBatch = {
      batch_id: crypto.randomUUID(), title: input.title.trim(), origin: input.origin, method: input.method,
      materials: materials.map(stripMaterial), reference_only: input.reference_only, notes: note_entries.map(formatBatchNote), note_entries,
      candidates: candidates.map(candidate => this.asOfNow(candidate, access, visibleItems)), ...keptReplies(input.raw_replies),
      status: candidates.length || input.raw_replies?.length ? "open" : "done", created_at: at, updated_at: at, revision: 1,
    };
    this.db.run(`INSERT INTO todo_batches (batch_id, origin, method, title, body_json, status, created_at, updated_at, revision, request_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [batch.batch_id, batch.origin, batch.method, batch.title,
      JSON.stringify({ materials, candidates, reference_only: batch.reference_only, notes: [], note_entries, ...(batch.raw_replies ? { raw_replies: [...batch.raw_replies] } : {}) } satisfies BatchBody), batch.status, at, at, 1, requestKey]);
    this.store.batchChanged(batch.batch_id);
    return { batch, replayed: false };
  }

  exportBatch(id: string): PlacementExport {
    const row = this.visibleRow(id);
    return { subject: { kind: TODO_BATCH_SUBJECT_KIND, id }, revision: String(row.revision), record: batchRecord(row) };
  }

  putBatch(record: PlacementRecord, requestId: string, targetId?: string): TodoBatch {
    const row = carriedBatch(record);
    let id = targetId;
    if (id === undefined) {
      const key = `copy:${requestId}`;
      const seen = this.db.get("SELECT batch_id FROM todo_batches WHERE request_id = ?", [key]) as { batch_id: string } | undefined;
      if (seen) return this.get(seen.batch_id, { actor: "other", actorId: "" });
      id = crypto.randomUUID();
      row.request_id = key;
    }
    const here = this.db.get("SELECT * FROM todo_batches WHERE batch_id = ?", [id]) as BatchRow | undefined;
    if (here) {
      if (sameCarriedRecord(batchRecord(here), batchRecord({ ...row, batch_id: id }),
        { json: ["body_json"] })) return this.get(id, { actor: "other", actorId: "" });
      throw todoErrors.conflict("Destination has a different version of the batch", { key: "todo.error.batch-destination-conflict" });
    }
    this.db.run(`INSERT INTO todo_batches (batch_id, origin, method, title, body_json, status, created_at, updated_at, revision, request_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id, row.origin, row.method, row.title, row.body_json, row.status, row.created_at, row.updated_at, row.revision, row.request_id ?? null]);
    this.store.batchChanged(id);
    return this.get(id, { actor: "other", actorId: "" });
  }

  removeCarriedBatch(id: string, revision: string): boolean {
    const row = this.db.get("SELECT revision FROM todo_batches WHERE batch_id = ?", [id]) as { revision: number } | undefined;
    if (!row) return false;
    if (String(row.revision) !== revision) throw todoErrors.conflict("To-do batch changed during move", { key: "todo.error.batch-move-changed" });
    const removed = Number(this.db.run("DELETE FROM todo_batches WHERE batch_id = ? AND revision = ?", [id, row.revision]).changes) === 1;
    if (removed) this.store.batchChanged(id);
    return removed;
  }

  apply(batchId: string, decisions: readonly TodoCandidateDecision[], access: TodoAccess): TodoApplyResult {
    const row = this.visibleRow(batchId), body = decodeBody(row);
    body.candidates = body.candidates.map(candidate => this.afterUndo(candidate));
    const changeBatch = crypto.randomUUID(), at = this.store.clock().toISOString();
    const results: { candidate_id: string; action: string; item_id: string | null }[] = [];
    const adopted = new Set<string>();
    this.store.inTransaction(() => {
      for (const dec of decisions) {
        const index = body.candidates.findIndex(candidate => candidate.candidate_id === dec.candidate_id);
        const candidate = body.candidates[index];
        if (!candidate) throw todoErrors.not_found("Candidate not found in batch", { key: "todo.error.candidate-not-found" });
        if (candidate.decision) throw todoErrors.conflict("Candidate already has a decision", { key: "todo.error.candidate-decided", args: { title: candidate.title } });
        const sources: TodoSourceInput[] = candidate.evidence.map(entry => {
          const mat = body.materials[entry.material - 1]!;
          const title = mat.title || (tryUiText("todo.batch.material-fallback", { n: mat.index }) ?? `Material ${mat.index}`);
          return { ...todoSourceRef(row.origin === "onboarding" ? "todo.source.onboarding" : "todo.source.material"), title, excerpt: entry.excerpt, reason: candidate.why, subject: mat.subject, open: mat.open };
        });
        const keys = [...new Set(candidate.evidence.map(entry => body.materials[entry.material - 1]!.source_key))];
        let itemId: string | null = null, record = candidate.existing, outcome: NonNullable<TodoCandidate["decision"]>["action"];
        if (dec.action === "ignore") outcome = "ignored";
        else if (dec.action === "add") {
          const edits = dec.edits ?? {};
          const fields: TodoFields = {
            title: edits.title ?? candidate.title, notes: edits.notes ?? candidate.why,
            due_date: edits.due_date !== undefined ? edits.due_date : candidate.due_date,
            due_time: edits.due_time !== undefined ? edits.due_time : edits.due_date === null ? null : candidate.due_time,
            planned_date: edits.planned_date !== undefined ? edits.planned_date : null,
            waiting: candidate.kind === "waiting" && candidate.waiting ? { who: candidate.waiting.who, what: candidate.waiting.what, follow_up_on: null,
              contact: candidate.waiting.address ? { channel: "email", address: candidate.waiting.address } : null, since: candidate.waiting.since ?? undefined } : undefined,
          };
          itemId = this.store.create({ ...fields, title: fields.title!, status: candidate.kind === "waiting" ? "waiting" : "open", sources }, access, changeBatch).item.id;
          outcome = "added";
        } else {
          if (!candidate.existing) throw todoErrors.invalid("Candidate has no matching to-do", { key: "todo.error.candidate-unmatched", args: { title: candidate.title } });
          const target = this.store.get(candidate.existing.item_id, access);
          itemId = target.id;
          record = settled(currentExisting(candidate.existing, target), dec.action, dec.accept_protected ?? []);
          if (dec.action === "update" || dec.action === "reopen") {
            if (Object.keys(record.changes).length) this.store.update(target.id, record.changes as TodoFields, access, changeBatch);
            if (dec.action === "reopen") this.store.setStatus(target.id, "open", access, changeBatch);
          }
          if (dec.action === "complete") this.store.setStatus(target.id, "done", access, changeBatch);
          for (const source of sources) {
            const current = this.store.get(target.id, access);
            if (!current.sources.some(existing => materialSourceKey({ subject: existing.subject, text: existing.excerpt }) === materialSourceKey({ subject: source.subject, text: source.excerpt }) && existing.excerpt === source.excerpt)) {
              this.store.addSource(target.id, source, access, changeBatch);
            }
          }
          outcome = dec.action === "merge" ? "merged" : "updated";
        }
        const reason = (dec.ignore_reason ?? "").trim();
        for (const key of keys) {
          this.db.run(`INSERT INTO todo_source_memory (source_key, fingerprint, decision, item_id, reason, at) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT (source_key, fingerprint) DO UPDATE SET decision = excluded.decision, item_id = excluded.item_id, reason = excluded.reason, at = excluded.at`,
          [key, fingerprint(candidate), outcome === "ignored" ? "ignored" : "handled", itemId, reason, at]);
        }
        if (itemId) adopted.add(candidate.candidate_id);
        body.candidates[index] = { ...candidate, existing: record, decision: { action: outcome, item_id: itemId, reason, at, change_id: changeBatch } };
        results.push({ candidate_id: candidate.candidate_id, action: outcome, item_id: itemId });
      }
      const decisionsById = new Map(body.candidates.map(candidate => [candidate.candidate_id, candidate.decision]));
      for (const candidate of body.candidates) {
        const ownItem = candidate.decision?.item_id;
        if (!ownItem || candidate.decision?.action !== "added") continue;
        for (const other of new Set(candidate.depends_on)) {
          if (!adopted.has(candidate.candidate_id) && !adopted.has(other)) continue;
          const otherItem = decisionsById.get(other)?.item_id;
          if (!otherItem || ownItem === otherItem || this.store.get(ownItem, access).links.some(link => link.kind === "todo" && link.subject.id === otherItem)) continue;
          this.store.link(ownItem, { add: { kind: "todo", subject: { kind: TODO_SUBJECT_KIND, id: otherItem }, title: this.store.get(otherItem, access).title, relation: "blocked_by", outcome: null, open: null } }, access, changeBatch);
        }
      }
      const status = body.candidates.every(candidate => candidate.decision) ? "done" : "open";
      const updated = this.db.run("UPDATE todo_batches SET body_json = ?, status = ?, updated_at = ?, revision = revision + 1 WHERE batch_id = ? AND revision = ?", [JSON.stringify(body), status, at, batchId, row.revision]);
      if (updated.changes !== 1) throw todoErrors.conflict("To-do batch changed before applying decisions", { key: "todo.error.batch-changed" });
    });
    this.store.batchChanged(batchId);
    return { batch: this.get(batchId, access), change_batch_id: changeBatch, results };
  }

  /** Undoes a change to the to-dos and, when it came from choices about a batch, the candidates it ignored with it. */
  revert(target: TodoRevertInput, access: TodoAccess): { items: TodoItem[]; removed_ids: string[] } {
    return this.store.inTransaction(() => {
      const chosenAgain = target.batch_id ? this.takeBackIgnored(target.batch_id) : false;
      return chosenAgain && !this.db.get("SELECT 1 FROM todo_changes WHERE batch_id = ?", [target.batch_id!]) ? { items: [], removed_ids: [] } : this.store.revert(target, access);
    });
  }

  /** The candidates that change ignored wait for a choice again, and the same materials offer them again. */
  private takeBackIgnored(changeId: string): boolean {
    const row = this.db.get(`SELECT * FROM todo_batches WHERE EXISTS (SELECT 1 FROM json_each(todo_batches.body_json, '$.candidates') AS candidate
      WHERE candidate.value ->> '$.decision.change_id' = ? AND candidate.value ->> '$.decision.action' = 'ignored')`, [changeId]) as BatchRow | undefined;
    if (!row) return false;
    const body = decodeBody(row);
    body.candidates = body.candidates.map(candidate => {
      if (candidate.decision?.change_id !== changeId || candidate.decision.action !== "ignored") return candidate;
      for (const { material } of candidate.evidence) {
        this.db.run("DELETE FROM todo_source_memory WHERE source_key = ? AND fingerprint = ? AND decision = 'ignored'", [body.materials[material - 1]!.source_key, fingerprint(candidate)]);
      }
      return { ...candidate, decision: null };
    });
    this.db.run("UPDATE todo_batches SET body_json = ?, status = 'open', updated_at = ?, revision = revision + 1 WHERE batch_id = ?", [JSON.stringify(body), this.store.clock().toISOString(), row.batch_id]);
    this.store.batchChanged(row.batch_id);
    return true;
  }

  close(batchId: string, access: TodoAccess): TodoBatch {
    return this.store.inTransaction(() => {
      const row = this.visibleRow(batchId), body = decodeBody(row);
      const candidates = body.candidates.map(candidate => this.afterUndo(candidate));
      if (row.status === "done" && candidates.every((candidate, index) => candidate === body.candidates[index])) return this.get(batchId, access);
      body.candidates = candidates;
      const changed = this.db.run(`UPDATE todo_batches SET body_json = ?, status = 'done', updated_at = ?, revision = revision + 1 WHERE batch_id = ? AND revision = ?`,
        [JSON.stringify(body), this.store.clock().toISOString(), batchId, row.revision]);
      if (changed.changes !== 1) throw todoErrors.conflict("To-do batch changed before closing", { key: "todo.error.batch-changed" });
      this.store.batchChanged(batchId);
      return this.get(batchId, access);
    });
  }

  reopen(batchId: string, revision: number, access: TodoAccess): TodoBatch {
    return this.store.inTransaction(() => {
      this.visibleRow(batchId);
      const changed = this.db.run("UPDATE todo_batches SET status = 'open', updated_at = ?, revision = revision + 1 WHERE batch_id = ? AND revision = ? AND status = 'done'", [this.store.clock().toISOString(), batchId, revision]);
      if (changed.changes !== 1) throw todoErrors.conflict("To-do batch changed since it was closed", { key: "todo.error.batch-changed" });
      this.store.batchChanged(batchId);
      return this.get(batchId, access);
    });
  }
}

const defineBatch = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  permissions: readonly string[], audiences: ActionDefinition["action"]["audiences"], extra: Partial<ActionDefinition["action"]> = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`todo.${name}`, operation, { title, description, scope: "project", audiences: [...audiences], permissions: [...permissions], subject_kinds: [TODO_BATCH_SUBJECT_KIND], input_schema: input, output_schema: output, ...extra });
const READ = ["todo:read"], WRITE = ["todo:read", "todo:write"], ALL_AUD = ["user", "agent", "workflow", "mcp"] as const;

export const todoOnboardingActions = {
  draft: defineBatch<{ batch: OnboardingDraftBatch }>()("onboarding.draft", "从初始材料生成待办草稿",
    "Drafts reviewable starter to-dos from your onboarding materials without creating them yet. Retrying returns the same draft.", "local_write",
    ONBOARDING_DRAFT_INPUT_SCHEMA, ONBOARDING_DRAFT_RESULT_SCHEMA, [...WRITE, "model:invoke"], ["user"],
    { invalidates: [], execution: { cost: "metered" }, scheduling: "concurrent", result_subject: { id: "batch.batch_id", revision: "batch.revision" },
      intake: { intake_id: "onboarding.drafts", item_kind: TODO_BATCH_SUBJECT_KIND, accepts: [{ kind: "drafts", get: { capability_id: "todo.onboarding.get" }, keep: { capability_id: "todo.onboarding.keep" } }] } }),
  get: defineBatch<{ batches: OnboardingDraftBatch[] }>()("onboarding.get", "读取初始待办草稿", "Reads starter to-do drafts and their current review status.", "query",
    ONBOARDING_DRAFT_GET_INPUT_SCHEMA, ONBOARDING_DRAFT_GET_RESULT_SCHEMA, READ, ["user"]),
  keep: defineBatch<{ batch: OnboardingDraftBatch }>()("onboarding.keep", "采用初始待办草稿", "Adopt the selected starter drafts according to their relationship to existing to-dos, including matching, updating, completing or reopening items. Skip drafts already handled.", "local_write",
    ONBOARDING_DRAFT_KEEP_INPUT_SCHEMA, ONBOARDING_DRAFT_KEEP_RESULT_SCHEMA, WRITE, ["user"], { invalidates: [] }),
};

const EXISTING_ACTIONS = {
  same: "todo.onboarding.related-existing", conflict: "todo.onboarding.existing-conflict", update: "todo.onboarding.existing-update",
  maybe_done: "todo.onboarding.existing-complete", reopen: "todo.onboarding.existing-reopen",
} as const;

const ONBOARD_KIND_KEYS = { request: "todo.onboarding.kind-request", commitment: "todo.onboarding.kind-commitment", waiting: "todo.onboarding.kind-waiting", suggestion: "todo.onboarding.kind-suggestion" } as const;
const ONBOARD_STATE: Record<TodoCandidate["kind"], OnboardingDraftCandidate["label"]["state"]> = { request: "answer", commitment: "running", waiting: "waiting", suggestion: "idle" };
const textArg = (name: string, value: string): TextArg => ({ name, kind: "text", text: value });

function onboardingDraftBatch(batch: TodoBatch): OnboardingDraftBatch {
  const notes: TextRef[] = batch.note_entries ? batch.note_entries.map(entry => batchNoteRef(entry)) : batch.notes.map(note => ({ literal: note }));
  for (const reply of batch.raw_replies ?? []) {
    const { key, titles } = todoReplyLabel(batch, reply, n => tryUiText("todo.batch.material-fallback", { n }) ?? `Material ${n}`);
    notes.push({ key, args: [{ name: "materials", kind: "list", items: titles }] }, { literal: reply.text });
  }
  return { batch_id: batch.batch_id, revision: batch.revision, notes, reference_only: batch.reference_only.length, ...(batch.truncated ? { truncated: true as const } : {}),
    candidates: batch.candidates.map(candidate => {
      const dateArg: TextArg | null = candidate.due_date ? { name: "date", kind: "date", at: candidate.due_date, style: "month-day" } : null;
      const meta: TextRef[] = [
        ...(dateArg ? [candidate.due_phrase ? { key: "todo.onboarding.due-written", args: [dateArg, textArg("phrase", candidate.due_phrase)] } : { key: "todo.onboarding.due", args: [dateArg] }] : []),
        ...(candidate.kind === "waiting" && candidate.waiting ? [{ key: "todo.onboarding.waiting-who", args: [textArg("who", candidate.waiting.who)] }] : candidate.owner.stated ? [] : [{ key: "todo.onboarding.owner-unclear" }]),
        ...(candidate.existing ? [{ key: EXISTING_ACTIONS[candidate.existing.relation], args: [textArg("title", candidate.existing.title)] }] : []),
        ...(candidate.unverified ? [{ key: "todo.onboarding.unverified" }] : []),
      ];
      return { candidate_id: candidate.candidate_id, title: candidate.title, selected: candidate.selected,
        label: { text: { key: ONBOARD_KIND_KEYS[candidate.kind] }, state: ONBOARD_STATE[candidate.kind] }, meta,
        ...(candidate.evidence[0] ? { evidence: candidate.evidence[0].excerpt } : {}),
        decision: candidate.decision ? { item_id: candidate.decision.item_id } : null };
    }) };
}

const changeValues = object(Object.fromEntries(["title", "due_date", "due_time", "planned_date", "notes"].map(key => [key, nullable(text)])), []);
const candidateFields = {
  candidate_id: id, kind: { enum: ["request", "commitment", "waiting", "suggestion"] }, title: text, why: text,
  owner: object({ value: text, stated: { type: "boolean" } }), due_date: nullable(date), due_time: nullable(time), due_phrase: nullable(text),
  suggested_date: nullable(date), topic: nullable(text), waiting: nullable(object({ who: text, what: text, address: nullable(text), since: nullable(date) })),
  evidence: array(object({ material: { type: "integer", minimum: 1 }, excerpt: text })), uncertain: array(text), depends_on: array(id),
  existing: nullable(object({ item_id: id, title: text, relation: { enum: ["same", "update", "conflict", "maybe_done", "reopen"] }, changes: changeValues,
    protected: array(object({ field: { enum: ["title", "due_date", "due_time", "planned_date", "notes"] }, value: nullable(text) })), reason: text })),
  selected: { type: "boolean" },
  decision: nullable(object({ action: { enum: ["added", "merged", "updated", "ignored"] }, item_id: nullable(id), reason: text, at: text, change_id: id })),
};
const batchSchema = object({
  batch_id: id, title: text, origin: { enum: ["assistant", "onboarding", "manual"] }, method: text,
  materials: array(object({ index: { type: "integer", minimum: 1 }, title: text, subject: nullable(subject), open: nullable(open), received_at: nullable(text), read: { enum: ["read", "truncated", "failed"] }, note: text, failure: nullable({ enum: ["quota", "permission", "other"] }) })),
  candidates: array(object({ ...candidateFields, unverified: { type: "boolean" } }, Object.keys(candidateFields))),
  reference_only: array(object({ summary: text, material: { type: "integer", minimum: 1 } })),
  notes: array(text),
  note_entries: array(object({ kind: { enum: ["ignored_again", "handled_again", "unread_replies", "material_unreadable"] }, count: { type: "integer", minimum: 0 }, index: { type: "integer", minimum: 1 }, title: text, read: { enum: ["truncated", "failed"] }, note: text }, ["kind"])),
  truncated: { const: true },
  raw_replies: array(object({ materials: array({ type: "integer", minimum: 1 }), text, json_invalid: { const: true }, truncated: { const: true } }, ["materials", "text"])),
  status: { enum: ["open", "done"] }, created_at: text, updated_at: text, revision: { type: "integer", minimum: 1 },
}, ["batch_id", "title", "origin", "method", "materials", "candidates", "reference_only", "notes", "status", "created_at", "updated_at", "revision"]);
const batchReader = defineSubjectContextAction("todo.batch.subject.read", TODO_BATCH_SUBJECT_KIND, "task organization result", READ);

export const todoOrganizeActions = {
  extract: defineBatch<{ batch: TodoBatch; replayed: boolean }>()("organize.extract", "从材料整理待办",
    "Read the authorized materials first and pass their full text. Extract requests, commitments, waiting items and suggestions, compare them with existing to-dos and save a draft for review without changing any to-do. Use basic by default and organizer for the Todo organizer. Put the person’s current instructions in request and their names or nicknames in me.", "local_write",
    object({ materials: { ...array(materialInput), minItems: 1, maxItems: 50, title: "Materials", title_text: { key: "todo.field.materials" } }, title: text, request: { ...text, title: "User instructions", title_text: { key: "todo.field.request" } }, request_id: { ...id, title: "Request ID", title_text: { key: "todo.field.request-id" } },
      origin: { enum: ["onboarding"], title: "Triggered during onboarding", title_text: { key: "todo.field.origin" } }, me: { ...array({ ...text, minLength: 1, maxLength: 40 }), maxItems: 8, title: "Names or nicknames for the user in the materials", title_text: { key: "todo.field.me" } },
      method: { ...choices([["basic", "Basic organization", { key: "todo.field.method-basic" }], ["organizer", "Todo organizer method", { key: "todo.agent-prompt.todo-organize-organizer.title" }]], "Organization method"), title_text: { key: "todo.field.method" } } }, ["materials"]),
    object({ batch: batchSchema, replayed: { type: "boolean" } }), [...WRITE, "model:invoke"], ALL_AUD,
    { invalidates: [], execution: { cost: "metered" }, scheduling: "concurrent", result_subject: { id: "batch.batch_id", revision: "batch.revision" },
      result_view: { summary: "Organize result saved for review", summary_text: { owner: "workbench", key: "common.presentation.done" }, title_pointer: "/batch/title", truncated_pointer: "/batch/truncated" },
      undo: { capability_id: "todo.organize.close", input: { id: "batch.batch_id" } } }),
  list: withResultItems(defineBatch<Page<TodoBatch>>()("organize.list", "列出整理结果", "Page through pending review batches or request all batches, including closed ones.", "query",
    object({ ...pageFields, status: choices([["open", "Awaiting review"], ["all", "All"]], "Filter") }, []), pageOutput(batchSchema), READ, ALL_AUD), { list: "items", id: "batch_id", title: "title" }),
  get: defineBatch<{ batch: TodoBatch }>()("organize.get", "读取整理结果", "Reads an organize result’s candidates, source excerpts, matches with existing to-dos, and extra notes.", "query",
    object({ id }), object({ batch: batchSchema }), READ, ALL_AUD),
  apply: defineBatch<TodoApplyResult>()("organize.apply", "应用整理结果", "Apply the person’s choices atomically to add, merge, update, complete, reopen or skip candidates. Use change_batch_id to undo the whole batch.", "local_write",
    object({ id, decisions: { ...array(decision), minItems: 1, title: "Your decisions", title_text: { key: "todo.field.decisions" } } }, ["id", "decisions"]),
    object({ batch: batchSchema, change_batch_id: id, results: array(object({ candidate_id: id, action: text, item_id: nullable(id) })) }), WRITE, ALL_AUD,
    { invalidates: [], result_subject: { id: "batch.batch_id", revision: "batch.revision" }, undo: { capability_id: "todo.changes.revert", input: { batch_id: "change_batch_id" } } }),
  close: defineBatch<{ batch: TodoBatch; closed?: { id: string; revision: number } }>()("organize.close", "关闭整理结果", "Closes this organize result while keeping unhandled candidates intact so you can reopen it later.", "local_write",
    object({ id }), object({ batch: batchSchema, closed: object({ id, revision: { type: "integer", minimum: 1 } }) }, ["batch"]), WRITE, ALL_AUD, { invalidates: [], result_subject: { id: "batch.batch_id", revision: "batch.revision" },
      undo: { capability_id: "todo.organize.reopen", input: { id: "closed.id", revision: "closed.revision" } } }),
  reopen: defineBatch<{ batch: TodoBatch }>()("organize.reopen", "重新打开整理结果", "Open a closed organize result again, while it is as it was when it was closed (revision).", "local_write",
    object({ id, revision: { type: "integer", minimum: 1, title: "Version when closed", title_text: { key: "todo.field.closed-revision" } } }), object({ batch: batchSchema }), WRITE, ALL_AUD, { invalidates: [], result_subject: { id: "batch.batch_id", revision: "batch.revision" } }),
  subject: { ...batchReader, action: { ...batchReader.action, description: "Reads an organize result’s current content, version, and links for accurate reference.", execution: { cost: "none" as const } } },
};

export interface TodoOrganizePorts extends TodoStores {
  modelAvailability(): ActionAvailability;
  complete?: TodoModelCall;
  today?(): string;
  access(caller: ActionCallContext): TodoAccess;
}

const LABELS: Record<string, [string, string]> = {
  request: ["todo.review.kind-request", "Action needed"], commitment: ["todo.review.kind-commitment", "Your commitment"],
  waiting: ["todo.review.kind-waiting", "Waiting on"], suggestion: ["todo.review.kind-suggestion", "Suggestion"],
  added: ["todo.review.done-added", "Added"], merged: ["todo.review.done-merged", "Merged"],
  same: ["todo.batch.relation-same", "Same to-do"], conflict: ["todo.batch.relation-conflict", "Conflicts with your edits"],
  update: ["todo.batch.relation-update", "Suggested update"], maybe_done: ["todo.batch.relation-maybe-done", "May be complete"], reopen: ["todo.batch.relation-reopen", "Suggested reopening"],
  updated: ["todo.review.done-updated", "Updated"], ignored: ["todo.review.done-ignored", "Ignored"],
};
const labelOf = (key: string) => { const entry = Object.hasOwn(LABELS, key) ? LABELS[key]! : null; return (entry ? tryUiText(entry[0]) : undefined) ?? entry?.[1] ?? key; };

/** Plain text of a batch for readers (the Assistant's work view, search). */
export function batchText(batch: TodoBatch): string {
  const statusLabel = batch.status === "open" ? (tryUiText("todo.batch.status-open") ?? "Awaiting review") : (tryUiText("todo.batch.status-done") ?? "Closed");
  const lines = [tryUiText("todo.context.status-line", { status: statusLabel }) ?? `Status: ${statusLabel}`,
    ...batch.notes.map(note => tryUiText("todo.context.notes-line", { notes: note }) ?? `Note: ${note}`)];
  for (const candidate of batch.candidates) {
    const due = [candidate.due_date, candidate.due_time].filter(Boolean).join(" ");
    const relation = candidate.existing ? labelOf(candidate.existing.relation) : "";
    const parts = [
      `[${labelOf(candidate.kind)}] ${candidate.title}${candidate.decision ? ` (${labelOf(candidate.decision.action)})` : ""}`,
      ...(candidate.due_date ? [tryUiText("todo.batch.due-inline", { date: due }) ?? `due ${due}`] : []),
      ...(candidate.existing ? [tryUiText("todo.batch.existing-relation-line", { title: candidate.existing.title, relation }) ?? `existing "${candidate.existing.title}": ${relation}`] : []),
    ];
    lines.push(`- ${parts.length > 1 ? (activeUiLocale() ? format.list.text(parts) : new Intl.ListFormat(activeUiIntlLocale()).format(parts)) : parts[0]}`);
    for (const entry of candidate.evidence) {
      const source = batch.materials[entry.material - 1]?.title || (tryUiText("todo.batch.material-fallback", { n: entry.material }) ?? (tryUiText("todo.source.material") ?? "Material"));
      lines.push("  " + (candidate.unverified
        ? (tryUiText("todo.batch.evidence-unverified-line", { source, excerpt: entry.excerpt }) ?? `Evidence (${source}, unverified): ${entry.excerpt}`)
        : (tryUiText("todo.batch.evidence-line", { source, excerpt: entry.excerpt }) ?? `Evidence (${source}): ${entry.excerpt}`)));
    }
  }
  for (const reply of batch.raw_replies ?? []) {
    const { key, titles } = todoReplyLabel(batch, reply, n => tryUiText("todo.batch.material-fallback", { n }) ?? `Material ${n}`);
    lines.push(uiText.text(key, { materials: listArg(titles) }));
    if (reply.truncated) lines.push(uiText.text("common.model.answer-truncated"));
    lines.push(reply.text);
  }
  return lines.join("\n");
}

async function waitForOrganization(waiters: Set<() => void>, caller: ActionExecutionContext) {
  const signal = caller.signal && caller.execution_signal ? AbortSignal.any([caller.signal, caller.execution_signal]) : caller.signal ?? caller.execution_signal;
  caller.on_progress?.({ stage: "waiting", progress: 0 });
  signal?.throwIfAborted();
  await new Promise<void>(resolve => {
    const resume = () => { waiters.delete(resume); signal?.removeEventListener("abort", resume); resolve(); };
    waiters.add(resume);
    signal?.addEventListener("abort", resume, { once: true });
  });
  signal?.throwIfAborted();
}

const validEdits = (edits: TodoCandidateDecision["edits"]): boolean =>
  !edits || ((edits.due_date == null || isTodoDate(edits.due_date)) && (edits.planned_date == null || isTodoDate(edits.planned_date)));

export function createTodoOrganizeHandlers(ports: TodoOrganizePorts): ActionHandlerBinding[] {
  const reading = <T>(run: (value: TodoOrganizer) => T) => ports.read(store => run(new TodoOrganizer(store)));
  const writing = <T>(run: (value: TodoOrganizer) => T) => ports.write(store => run(new TodoOrganizer(store)));
  type ExtractInput = typeof todoOrganizeActions.extract extends ActionDefinition<infer I, unknown> ? I : never;
  const organize = async (input: ExtractInput, caller: ActionExecutionContext, access: TodoAccess) => {
    if (!ports.complete) throw actionErrorFromAvailability(todoModelRequired());
    const existing = ports.read(store => store.list(access).filter(item => item.archived_at === null));
    const byId = new Map(existing.map(item => [item.id, item])), today = ports.today?.() ?? localDate();
    const drafts: TodoCandidateDraft[] = [], reference: TodoBatch["reference_only"][number][] = [], rawReplies: TodoRawReply[] = [];
    const basic = "todo.organize.basic", organizer = input.method === "organizer", method = organizer ? "todo.organize.organizer" : basic;
    const parts = organizeCalls(input.materials), organized = new Set<number>(), unorganized = new Map<number, TodoMaterialFailure>(), validators: Array<() => void> = [];
    let failure: unknown;
    for (const [part, { pieces, evidence }] of parts.entries()) {
      caller.signal?.throwIfAborted();
      caller.on_progress?.({ stage: "organizing", progress: part / Math.max(parts.length, 1) });
      const kept = caller.kept_from_ai?.([
        ...existing.map(item => ({ kind: TODO_SUBJECT_KIND, id: item.id })),
        ...pieces.flatMap(piece => { const s = input.materials[piece.index]?.subject; return s ? [s] : []; }),
      ]) ?? [];
      const isKept = (kind: string, id: string) => kept.some(entry => entry.kind === kind && entry.id === id);
      const visibleExisting = kept.length ? existing.filter(item => !isKept(TODO_SUBJECT_KIND, item.id)) : existing;
      const visibleById = kept.length ? new Map(visibleExisting.map(item => [item.id, item])) : byId;
      const visiblePieces = kept.length ? pieces.filter(piece => {
        const s = input.materials[piece.index]?.subject;
        if (s && isKept(s.kind, s.id)) {
          unorganized.set(piece.index, "permission");
          failure ??= new ActionError("knowledge.excluded", "Knowledge source excluded from AI access", { kind: "forbidden", text_key: "common.error.forbidden" });
          return false;
        }
        return true;
      }) : pieces;
      if (!visiblePieces.length) continue;
      let parsed, reason: TodoMaterialFailure = "other", unread: Omit<TodoRawReply, "materials"> | undefined, replyValidate: (() => void) | undefined;
      try {
        const { prompt, text_materials } = organizePrompt(method, { materials: input.materials, pieces: visiblePieces, existing: visibleExisting, today, request: input.request, me: input.me });
        const reply = await ports.complete(prompt, { signal: caller.signal, ...(organizer ? { system: basic } : {}), output: { schema: TODO_ORGANIZE_REPLY_SCHEMA, name: "todo_organize" }, ...(text_materials ? { text_materials } : {}) });
        replyValidate = reply.validateResult;
        if (reply.json_invalid || reply.truncated) unread = { text: reply.text, ...replyFlags(reply) };
        else parsed = organizeCandidates(reply.value as TodoOrganizeReply, evidence, visibleById, today, new Set(visiblePieces.map(piece => piece.index + 1)));
      } catch (error) {
        caller.signal?.throwIfAborted();
        failure = error;
        const kind = actionErrorKind(error);
        reason = kind === "rate_limited" ? "quota" : kind === "forbidden" ? "permission" : "other";
      }
      if (replyValidate) { replyValidate(); validators.push(replyValidate); }
      if (!parsed) {
        const indexes = visiblePieces.map(piece => piece.index);
        for (const index of indexes) unorganized.set(index, reason);
        if (unread) rawReplies.push({ materials: indexes.map(index => index + 1), ...unread });
        continue;
      }
      for (const piece of visiblePieces) organized.add(piece.index);
      drafts.push(...parsed.candidates.map(draft => ({ ...draft, ref: `p${part}-${draft.ref}`, depends_on: draft.depends_on.map(ref => `p${part}-${ref}`) })));
      reference.push(...parsed.reference_only);
    }
    if (!rawReplies.length && !organized.size && unorganized.size) throw failure ?? todoErrors.model_invalid("No usable result from to-do extraction", { key: "todo.error.no-organized-result" });
    const materials = input.materials.map((material, index) => { const err = unorganized.get(index); return err ? { ...material, read: organized.has(index) ? "truncated" as const : "failed" as const, failure: err } : material; });
    return writing(value => {
      for (const validate of validators) validate();
      return value.create({ title: input.title ?? "", origin: input.origin === "onboarding" ? "onboarding" : caller.audience === "agent" ? "assistant" : "manual", method,
        materials, candidates: drafts, reference_only: reference, raw_replies: rawReplies, request_id: input.request_id }, access);
    });
  };
  const pending = new Map<string, Set<() => void>>();
  const extract = async (input: ExtractInput, caller: ActionExecutionContext) => {
    const access = ports.access(caller), requestId = input.request_id, key = todoRequestKey(access, requestId);
    if (!requestId || !key) return organize(input, caller, access);
    const active = pending.get(key);
    if (active) { await waitForOrganization(active, caller); await caller.beforeEffect(); caller.assert_authority_current?.(); }
    const replay = reading(value => value.byRequest(requestId, access));
    if (replay) return { batch: replay, replayed: true };
    if (active) throw todoErrors.not_found("No saved batch for the pending request", { key: "todo.review.result-unavailable" });
    const waiters = new Set<() => void>();
    pending.set(key, waiters);
    try { return await organize(input, caller, access); }
    finally { pending.delete(key); for (const resume of waiters) resume(); }
  };
  const modelAvailability = (caller: ActionCallContext) => actionAvailabilityForCaller(caller, ports.modelAvailability());
  return [
    bindActionHandler(todoOrganizeActions.extract, extract, { availability: modelAvailability }),
    bindActionHandler(todoOnboardingActions.draft, async (input, caller) => ({ batch: onboardingDraftBatch((await extract({ origin: "onboarding", title: input.title, request_id: input.request_id,
      materials: input.materials.map(m => ({ title: m.title, text: m.text })) }, caller)).batch) }), { availability: modelAvailability }),
    bindActionHandler(todoOnboardingActions.get, (input, caller) => reading(value => ({ batches: input.ids.map(bid => onboardingDraftBatch(value.get(bid, ports.access(caller)))) }))),
    bindActionHandler(todoOnboardingActions.keep, (input, caller) => writing(value => {
      const access = ports.access(caller), batch = value.get(input.id, access), wanted = new Set(input.keep);
      const decisions = batch.candidates.filter(c => wanted.has(c.candidate_id) && !c.decision).map(c => ({ candidate_id: c.candidate_id, action: actionFor(c) }));
      return { batch: onboardingDraftBatch(decisions.length ? value.apply(input.id, decisions, access).batch : batch) };
    })),
    bindActionHandler(todoOrganizeActions.list, (input, caller) => reading(value => value.list(ports.access(caller), input.status ?? "open", input))),
    bindActionHandler(todoOrganizeActions.get, (input, caller) => reading(value => ({ batch: value.get(input.id, ports.access(caller)) }))),
    bindActionHandler(todoOrganizeActions.apply, (input, caller) => writing(value => {
      if (!input.decisions.every(entry => validEdits(entry.edits))) throw todoErrors.invalid("Invalid date or time in candidate edits", { key: "todo.error.date-time-invalid" });
      return value.apply(input.id, input.decisions, ports.access(caller));
    })),
    bindActionHandler(todoOrganizeActions.close, (input, caller) => writing(value => {
      const access = ports.access(caller), open = value.get(input.id, access).status === "open", batch = value.close(input.id, access);
      return { batch, ...(open ? { closed: { id: batch.batch_id, revision: batch.revision } } : {}) };
    })),
    bindActionHandler(todoOrganizeActions.reopen, (input, caller) => writing(value => ({ batch: value.reopen(input.id, input.revision, ports.access(caller)) }))),
    bindActionHandler(todoOrganizeActions.subject, (input, caller) => reading(value => {
      const found = value.get(input.subject_id, ports.access(caller));
      const title = found.title || (tryUiText("todo.batch.default-title", { count: found.materials.length }) ?? `Organize ${found.materials.length} materials`);
      return subjectContextPage({ subject: { kind: TODO_BATCH_SUBJECT_KIND, id: found.batch_id }, revision: String(found.revision), title, content: batchText(found),
        open: { surface: TODO_PLUGIN_ID, id: "batch:" + found.batch_id } }, input, caller);
    })),
  ];
}
