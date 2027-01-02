import type { PluginRequestWriter, PluginUiClient, PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTopic, Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ActionError, sameCarriedRecord, type ActionDefinition, type DeepReadonly, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import { madeOnce, defineErrorCodes, finishMappedPage, isIsoTimestamp, isRecord, mergeUnseenItems, pageWindow, sha256Json, stampItems } from "@molis-ai/molis-work-plugin-sdk";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DEFAULT_PAGE_SIZE, isValidCalendarDate, QUESTION_TYPES, SUBMISSION_SOURCES, usesOptions, type ResultAnalysis } from "./pagination.js";
import {
  formContent, questionContent, type FixedForm,
  type FormBefore,
  type FormQuestion,
  type FormQuestionInput,
  type FormQuestionType,
  type FormRecord,
  type FormStatus,
  type FormSubmissionRecord,
  type FormSubmissionSource,
} from "./contract.js";
import { FORM_ANSWER_FORMAT } from "./fillpage.js";
import type { FormTable, FormTableLink } from "./tables.js";

/**
 * Form's own error codes, every one `form.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status
 * (SDK `actionHttpStatus`), so Form keeps no status table of its own. Every status is the one Form's own route answered before.
 */
export const formErrors = defineErrorCodes("form", {
  invalid: "invalid",
  not_found: "not_found",
  /** The record changed since the caller read it. */
  conflict: "conflict",
  unavailable: "conflict",
  /** The form is not collecting answers; the refusal says why and how to open it again. */
  closed: "conflict",
  /** An answer to the questions 「AI 生成题目」 asked first does not fit them; `details.problems` names each field and why. */
  answer_invalid: "invalid",
  /** A request id was already used for different answers or another version. */
  request_conflict: "conflict",
  /** The table the answers go to cannot take them now; the answers stay in the form. */
  table_unavailable: "conflict",
});

/**
 * The Form baseline. Each partition (the personal space or a project) has its own copy of this library (`<partition>/libraries/<plugin_uuid>.db`),
 * read with `form:read` and written with `form:write` via `services.database`; no row names its project, and deleting a project takes its
 * whole library with every answer in it. The platform keeps fixed versions separately.
 */
export const FORM_DATABASE: PartitionPluginDatabaseDeclaration = { deletion: { label: { key: "form.project-deletion.data" }, order: 20 }, version: 1, read_permission: "form:read", write_permission: "form:write", schema: `
  CREATE TABLE forms (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    source_text TEXT,
    status TEXT NOT NULL,
    share_id TEXT,
    questions_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL
  );
  CREATE INDEX forms_page ON forms (updated_at DESC, id DESC);
  CREATE TABLE submissions (
    id TEXT PRIMARY KEY,
    form_id TEXT NOT NULL,
    answers_json TEXT NOT NULL,
    submitted_at TEXT NOT NULL,
    form_version INTEGER NOT NULL,
    questions_json TEXT NOT NULL,
    request_id TEXT,
    source TEXT NOT NULL
  );
  CREATE INDEX submissions_page ON submissions (form_id, submitted_at DESC, id DESC);
  CREATE UNIQUE INDEX submissions_request ON submissions (form_id, request_id) WHERE request_id IS NOT NULL;
  CREATE TABLE form_tables (form_id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, item_id TEXT NOT NULL, title TEXT NOT NULL, automatic INTEGER NOT NULL);
  CREATE TABLE form_table_answers (form_id TEXT NOT NULL, submission_id TEXT NOT NULL, PRIMARY KEY (form_id, submission_id));
` };

/** The version a new form has until its first change. */
export const FORM_FIRST_VERSION = 1;

/** An untouched new form goes again. */
export const discardUndo = { capability_id: "form.discard", input: { id: "form.id" } } as const;

export const indexedTopics = ["self", "search"] as const;
export const afterWrite = { invalidates: [] } as const;

export function refreshMetadata<I, O>(definition: ActionDefinition<I, O>, metadata: Pick<ActionDefinition["action"], "invalidates" | "result_subject">): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, ...metadata } };
}

/** `objects: "same"`: only something kept beside the form moved on, such as a version that was pinned. */
export function notify(stores: FormStores, id: string, topics: readonly InvalidateTopic[] = indexedTopics, objects?: "same"): void {
  // The notice comes after the commit: once the caller's access has ended the Host refuses it, and the write and its result stand.
  try { stores.ui?.invalidate({ topics, subjects: [{ kind: "form", id }], ...(objects ? { objects } : {}) }); }
  catch { /* No notice for a caller whose access ended. */ }
}

export const formTitle = (record: { readonly title: string }): string => record.title || t.text("form.untitled");

/** Each of these commands affects one root object. Only a successful commit publishes the recorded change. */
export function notifyingWrite(stores: FormStores, topics: readonly InvalidateTopic[] = indexedTopics): FormStores["write"] {
  return async run => {
    let changedId: string | undefined;
    const result = await stores.write(store => run(withRecording(store, id => { changedId = id; })));
    if (changedId !== undefined) notify(stores, changedId, topics);
    return result;
  };
}

type FormRow = {
  id: string;
  title: string;
  description: string;
  source_text: string | null;
  status: string;
  share_id: string | null;
  questions_json: string;
  created_at: string;
  updated_at: string;
  version: number;
};

interface SubmissionRow {
  id: string;
  form_id: string;
  answers_json: string;
  submitted_at: string;
  form_version: number;
  questions_json: string;
  request_id: string | null;
  source: string;
}

interface StoreHandle {
  readonly db: FormSql;
  readonly partition: string;
  readonly atomically: <T>(run: () => T) => T;
  readonly release: () => void;
  readonly changed?: (id: string) => void;
}

const handles = new WeakMap<FormStore, StoreHandle>();
const handleOf = (store: FormStore): StoreHandle => handles.get(store)!;

function withRecording(store: FormStore, changed: (id: string) => void): FormStore {
  const handle = handleOf(store);
  return new FormStore(handle.db, handle.partition, handle.atomically, handle.release, changed);
}

/**
 * The SQL the store runs: its own connection to a partition's `libraries/<plugin_uuid>.db`, or the library the Runtime gives the plugin, inside one write
 * transaction or read-only. Reads are SELECT; writes are INSERT, UPDATE and DELETE.
 */
export interface FormSql {
  get(sql: string, parameters?: readonly FormSqlValue[]): Readonly<Record<string, unknown>> | null | undefined;
  all(sql: string, parameters?: readonly FormSqlValue[]): readonly Readonly<Record<string, unknown>>[];
  run(sql: string, parameters?: readonly FormSqlValue[]): { changes: number | bigint };
  readonly requests: PluginRequestWriter;
}
export type FormSqlValue = string | number | null;

/** Where the actions read and write: reads run on their own; a write waits for the call's authority and is one transaction. */
export interface FormStores {
  readonly ui?: Pick<PluginUiClient, "invalidate">;
  read<T>(run: (store: FormStore) => T): T;
  write<T>(run: (store: FormStore) => T): Promise<T>;
}

const formPageWindow = (request: PageRequest) => pageWindow(request, DEFAULT_PAGE_SIZE, ["string", "string"], reason => {
  throw formErrors.invalid(reason === "page_size" ? "Page size must be a positive safe integer" : "Page cursor is not valid", { key: "common.error.invalid" });
});

/** One partition's forms: the library is that partition's own, so a record's `project_id` is the partition this store was opened for. */
export class FormStore {
  /** `atomically` runs a write that takes several statements as one: a transaction of its own, or nothing more inside one. */
  constructor(db: FormSql, readonly partition: string, atomically: <T>(run: () => T) => T = run => run(), release: () => void = () => {}, changed?: (id: string) => void) {
    handles.set(this, { db, partition, atomically, release, changed });
  }

  close(): void { handleOf(this).release(); }

  list(): FormRecord[] {
    const h = handleOf(this);
    return queryRows<FormRow>(h.db, "SELECT * FROM forms ORDER BY datetime(updated_at) DESC, title COLLATE NOCASE").map(row => fromRow(row, h.partition));
  }

  listPage(request: PageRequest): Page<FormRecord> {
    const h = handleOf(this);
    const { size, after } = formPageWindow(request);
    const where = after ? "WHERE (updated_at, id) < (?, ?)" : "";
    const rows = queryRows<FormRow>(h.db, `SELECT * FROM forms ${where} ORDER BY updated_at DESC, id DESC LIMIT ?`, [...(after ?? []), size + 1]);
    return finishMappedPage(rows, size, row => [row.updated_at, row.id], row => fromRow(row, h.partition));
  }

  get(id: string): FormRecord {
    const h = handleOf(this);
    const row = h.db.get("SELECT * FROM forms WHERE id = ?", [id]) as FormRow | undefined;
    if (!row) throw formErrors.not_found("Form not found", { key: "form.error.not-found" });
    return fromRow(row, h.partition);
  }

  create(input: { title?: string; source_text?: string }): FormRecord {
    return insertDraft(handleOf(this), { title: normalizeTitle(input.title ?? ""), description: "", questions: [] }, input.source_text);
  }

  update(id: string, patch: DeepReadonly<{ read_version?: number; edited?: readonly string[]; title?: string; description?: string; questions?: readonly FormQuestionInput[] }>): FormRecord {
    return updateRecord(handleOf(this), this.get(id), patch);
  }

  publish(id: string): FormRecord {
    const h = handleOf(this), current = this.get(id);
    if (current.questions.some(question => usesOptions(question.type) && (question.options?.length ?? 0) < 2)) {
      throw formErrors.invalid("A choice question needs at least two options", { key: "form.error.options-required" });
    }
    if (current.status === "published" && current.share_id) return current;
    return transitionStatus(h, current, "published", current.share_id ?? crypto.randomUUID().slice(0, 12), "Form changed before collection started");
  }

  /** Undoes one change: what it replaced comes back only while the form is still the version that change made. Responses stay. */
  revert(id: string, version: number, before: DeepReadonly<FormBefore>): FormRecord {
    const h = handleOf(this), current = this.get(id);
    if (current.version !== version) throw formErrors.conflict("Form changed after the change being undone", { key: "form.error.changed" });
    const next: FormRecord = { ...current, title: normalizeTitle(before.title), description: before.description, status: before.status, share_id: before.share_id,
      questions: stampItems(current.questions, normalizeQuestions(before.questions), version + 1, sameQuestion), updated_at: new Date().toISOString(), version: version + 1 };
    const result = h.db.run("UPDATE forms SET title = ?, description = ?, status = ?, share_id = ?, questions_json = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?",
      [next.title, next.description, next.status, next.share_id, JSON.stringify(next.questions), next.updated_at, next.version, id, version]);
    if (result.changes !== 1) throw formErrors.conflict("Form changed during the undo", { key: "form.error.changed" });
    h.changed?.(id);
    return next;
  }

  received(requestId: string): (FormRecord & { truncated?: true }) | null {
    return delivered(this, "receive", requestId);
  }

  /** A paid answer still awaiting questions stays editable, separate from completed workflow deliveries. */
  handoffDraft(requestId: string): (FormRecord & { truncated?: true }) | null {
    return delivered(this, "draft", requestId);
  }

  /** One delivery makes one form, holding its source separately from the questions. */
  receive(requestId: string, title: string, questions: readonly FormQuestionInput[], description = "", sourceText?: string, truncated?: true): FormRecord & { truncated?: true } {
    return saveHandoff(this, "receive", requestId, title, sourceText, { questions, description }, truncated);
  }

  /** Stop collecting: the fill page says so and takes no more answers; answers already in stay. */
  closeCollection(id: string): FormRecord {
    const current = this.get(id);
    if (current.status === "closed") return current;
    return transitionStatus(handleOf(this), current, "closed", current.share_id, "Form changed before collection stopped");
  }

  /**
   * Answer files people sent back from the exported fill page. Each file is untrusted: it must name this form, carry
   * its own question snapshot and valid answers. The same answer imported twice counts once.
   */
  importAnswers(id: string, files: readonly { readonly name: string; readonly content: string }[],
    options: { source?: Exclude<FormSubmissionSource, "file"> } = {}): { imported: number; skipped: number; rejected: { name: string; reason: string }[] } {
    return importAnswerFiles(this, id, files, options.source ?? "preview");
  }

  /** One form as the record placement carries to another partition (`placement.export`). */
  exportRecord(id: string): PlacementExport {
    return buildExportRecord(this, id);
  }

  /** Writes a carried form here (`placement.put`). */
  putRecord(record: PlacementRecord, requestId: string, targetId?: string): FormRecord {
    return writeCarriedRecord(this, record, requestId, targetId);
  }

  /** New question and option IDs, no submissions or collection state. Only a direct placement copy carries the author's handoff. */
  copyDraft(content: FixedForm, requestId: string | undefined, versionUuid: string | null, sourceText?: string): FormRecord {
    const h = handleOf(this);
    return createOnce(this, versionUuid ? "continue" : "copy", requestId, versionUuid && { version_uuid: versionUuid }, () => insertDraft(h, content, sourceText));
  }

  /** Lets a form that went to another partition go from here (`placement.remove`), with its answers, only while it is still the version carried. */
  removeCarried(id: string, revision: string): boolean {
    const h = handleOf(this);
    return h.atomically(() => {
      const row = h.db.get("SELECT version FROM forms WHERE id = ?", [id]);
      if (!row) return false;
      if (this.exportRecord(id).revision !== revision) throw formErrors.conflict("Form changed during the move", { key: "form.error.changed" });
      clearAnswers(h.db, id);
      const removed = h.db.run("DELETE FROM forms WHERE id = ? AND version = ?", [id, row.version as number]).changes === 1;
      if (removed) h.changed?.(id);
      return removed;
    });
  }

  delete(id: string, discardVersion?: number): void {
    const h = handleOf(this);
    h.atomically(() => {
      const current = this.get(id);
      if (discardVersion !== undefined && (current.version !== discardVersion || this.tableLink(id)
        || h.db.get("SELECT 1 FROM submissions WHERE form_id = ? LIMIT 1", [id]))) {
        throw formErrors.conflict("Cannot discard a changed form", { key: "form.error.discard-changed" });
      }
      clearAnswers(h.db, id);
      h.db.run("DELETE FROM forms WHERE id = ?", [id]);
      h.changed?.(id);
    });
  }

  /** Where this form's answers go. Kept on this device: the table's plugin, and whether it is in use, are this device's too. */
  tableLink(id: string): FormTableLink | null {
    const row = handleOf(this).db.get("SELECT provider_id, item_id, title, automatic FROM form_tables WHERE form_id = ?", [id]);
    return row ? { provider_id: String(row.provider_id), item_id: String(row.item_id), title: String(row.title), automatic: row.automatic === 1 } : null;
  }

  /** Another table starts with none of the answers; the same one keeps count of what it has. */
  linkTable(id: string, link: FormTableLink | null): void {
    const h = handleOf(this);
    h.atomically(() => {
      this.get(id);
      const current = this.tableLink(id);
      if (current?.provider_id !== link?.provider_id || current?.item_id !== link?.item_id) h.db.run("DELETE FROM form_table_answers WHERE form_id = ?", [id]);
      if (!link) h.db.run("DELETE FROM form_tables WHERE form_id = ?", [id]);
      else h.db.run(`INSERT INTO form_tables (form_id, provider_id, item_id, title, automatic) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(form_id) DO UPDATE SET provider_id = excluded.provider_id, item_id = excluded.item_id, title = excluded.title, automatic = excluded.automatic`,
      [id, link.provider_id, link.item_id, link.title, link.automatic ? 1 : 0]);
    });
  }

  /** The answers the form's table does not have yet. */
  waitingAnswers(id: string): { form: FormRecord; link: FormTableLink | null; submissions: FormSubmissionRecord[] } {
    const submissions = queryRows<SubmissionRow>(handleOf(this).db, `SELECT * FROM submissions WHERE form_id = ?
      AND id NOT IN (SELECT submission_id FROM form_table_answers WHERE form_id = ?) ORDER BY submitted_at, id`, [id, id]).map(submissionFromRow);
    return { form: this.get(id), link: this.tableLink(id), submissions };
  }

  /** Counted only while the answers still go to the table that took them. */
  answersInTable(id: string, table: FormTable, submissionIds: readonly string[]): void {
    const h = handleOf(this);
    h.atomically(() => {
      const link = this.tableLink(id);
      if (link?.provider_id !== table.provider_id || link.item_id !== table.item_id) return;
      h.db.run("INSERT OR IGNORE INTO form_table_answers (form_id, submission_id) SELECT ?, value FROM json_each(?)", [id, JSON.stringify(submissionIds)]);
    });
  }

  submit(id: string, answers: Readonly<Record<string, string>>,
    options: { requestId?: string; source?: Exclude<FormSubmissionSource, "file"> } = {}): FormSubmissionRecord {
    return submitAnswers(this, id, answers, options.requestId, options.source ?? "preview");
  }

  listSubmissions(id: string): FormSubmissionRecord[] {
    this.get(id);
    return queryRows<SubmissionRow>(handleOf(this).db, "SELECT * FROM submissions WHERE form_id = ? ORDER BY datetime(submitted_at) DESC", [id]).map(submissionFromRow);
  }

  analyze(id: string): { form_id: string; submission_count: number } {
    this.get(id);
    return countSubmissionsFor(handleOf(this).db, id);
  }
}

function clearAnswers(db: FormSql, id: string): void {
  for (const table of ["submissions", "form_tables", "form_table_answers"]) db.run(`DELETE FROM ${table} WHERE form_id = ?`, [id]);
}

export function createFormOnce(store: FormStore, title: string, requestId?: string): FormRecord {
  return createOnce(store, "create", requestId, { title }, () => store.create({ title }));
}

export function keepFormHandoffDraft(store: FormStore, requestId: string, title: string, sourceText: string, reply: string, truncated?: true): FormRecord & { truncated?: true } {
  return saveHandoff(store, "draft", requestId, title, sourceText, { description: reply }, truncated);
}

/** Once the person supplies questions, later edits must not turn a delivered request back into a failed one. */
export function confirmFormHandoff(store: FormStore, requestId: string): FormRecord {
  const h = handleOf(store);
  return h.atomically(() => {
    const prior = store.received(requestId);
    if (prior) return prior;
    const draft = store.handoffDraft(requestId);
    if (!draft?.questions.length) throw formErrors.conflict("Handoff draft is missing or has no questions", { key: "form.error.handoff-changed" });
    h.db.requests.once<Delivered>({ operation: "receive", key: requestId, input: null }, () => ({ id: draft.id, ...(draft.truncated ? { truncated: true } : {}) }));
    return draft;
  });
}

export function appendFormQuestion(store: FormStore, id: string, prompt: string): FormRecord {
  const current = store.get(id);
  const title = prompt.trim() || (tryUiText("form.question.default-answer-prompt") ?? "Please enter your answer");
  const question: FormQuestion = { id: crypto.randomUUID(), type: "text", title, required: false, order: current.questions.length + 1 };
  return store.update(id, { questions: [...current.questions, question] });
}

export function readSubmissionPage(store: FormStore, id: string, request: PageRequest): Page<FormSubmissionRecord> & { analysis: ResultAnalysis } {
  const h = handleOf(store);
  const { size, after } = formPageWindow(request);
  store.get(id);
  const where = after ? "AND (submitted_at, id) < (?, ?)" : "";
  const rows = queryRows<SubmissionRow>(h.db, `SELECT * FROM submissions WHERE form_id = ? ${where} ORDER BY submitted_at DESC, id DESC LIMIT ?`,
    [id, ...(after ?? []), size + 1]);
  const page = finishMappedPage(rows, size, row => [row.submitted_at, row.id], submissionFromRow);
  if (after) return { ...page, analysis: countSubmissionsFor(h.db, id) };
  const sources = h.db.all("SELECT source, COUNT(*) AS count FROM submissions WHERE form_id = ? GROUP BY source", [id])
    .map(row => ({ source: String(row.source), count: Number(row.count) }));
  // Interpret each answer using the question saved with it. Text is counted here and read only on the requested page.
  const answers = h.db.all(`SELECT a.key AS question_id, q.value ->> 'type' AS question_type, q.value ->> 'title' AS title,
      CASE WHEN q.value ->> 'type' IN ('text','date') THEN '' ELSE a.value END AS bucket, COUNT(*) AS count
      FROM submissions s, json_each(s.answers_json) a JOIN json_each(s.questions_json) q ON a.key = q.value ->> 'id'
      WHERE s.form_id = ? AND a.value <> '' GROUP BY question_id, question_type, title, bucket`, [id])
    .map(row => ({ question_id: String(row.question_id), type: row.question_type as FormQuestionType, title: String(row.title),
      value: String(row.bucket), count: Number(row.count) }));
  return { ...page, analysis: { form_id: id, submission_count: sources.reduce((sum, row) => sum + row.count, 0), statistics: { sources, answers } } };
}

/** The one cast from the SQL rows to this store's row shapes: the columns are the schema's. */
function queryRows<Row extends FormRow | SubmissionRow>(db: FormSql, sql: string, parameters?: readonly FormSqlValue[]): Row[] {
  return db.all(sql, parameters) as unknown as Row[];
}

function countSubmissionsFor(db: FormSql, id: string) {
  const row = db.get("SELECT COUNT(*) AS count FROM submissions WHERE form_id = ?", [id]) as { count: number };
  return { form_id: id, submission_count: Number(row.count) };
}

function insertDraft(h: StoreHandle, content: FixedForm, sourceText?: string): FormRecord {
  const now = new Date().toISOString();
  const record: FormRecord = {
    id: crypto.randomUUID(),
    project_id: h.partition,
    title: content.title,
    description: content.description,
    ...(sourceText === undefined ? {} : { source_text: sourceText }),
    status: "draft",
    share_id: null,
    questions: stampItems([], normalizeQuestions(content.questions), 1, sameQuestion),
    created_at: now,
    updated_at: now,
    version: FORM_FIRST_VERSION,
  };
  h.db.run("INSERT INTO forms (id, title, description, source_text, status, share_id, questions_json, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [record.id, record.title, record.description, record.source_text ?? null, record.status, record.share_id,
    JSON.stringify(record.questions), record.created_at, record.updated_at, record.version]);
  h.changed?.(record.id);
  return record;
}

function updateRecord(h: StoreHandle, current: FormRecord, patch: DeepReadonly<{ read_version?: number; edited?: readonly string[]; title?: string; description?: string; questions?: readonly FormQuestionInput[] }>): FormRecord {
  const version = current.version + 1;
  const next: FormRecord = {
    ...current,
    title: patch.title !== undefined ? normalizeTitle(patch.title) : current.title,
    description: patch.description ?? current.description,
    questions: patch.questions !== undefined ? mergeQuestions(current.questions, patch.questions, patch.read_version, patch.edited, version) : current.questions,
    updated_at: new Date().toISOString(),
    version,
  };
  if (next.title === current.title && next.description === current.description && next.questions.length === current.questions.length &&
    next.questions.every((question, i) => {
      const old = current.questions[i]!;
      return question.id === old.id && question.copy_of === old.copy_of && question.order === old.order && sameQuestion(question, old);
    })) return current;
  const result = h.db.run("UPDATE forms SET title = ?, description = ?, questions_json = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?", [next.title, next.description, JSON.stringify(next.questions), next.updated_at, next.version, current.id, current.version]);
  if (result.changes !== 1) throw formErrors.conflict("Form changed before saving", { key: "form.error.conflict" });
  h.changed?.(current.id);
  return next;
}

function transitionStatus(h: StoreHandle, current: FormRecord, status: FormStatus, share_id: string | null, conflictMessage: string): FormRecord {
  const next: FormRecord = { ...current, status, share_id, updated_at: new Date().toISOString(), version: current.version + 1 };
  const result = h.db.run("UPDATE forms SET status = ?, share_id = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?", [next.status, next.share_id, next.updated_at, next.version, current.id, current.version]);
  if (result.changes !== 1) throw formErrors.conflict(conflictMessage, { key: "form.error.changed" });
  h.changed?.(current.id);
  return next;
}

/** What a delivery made: the form, and whether the answer it was made from was cut short. */
interface Delivered { readonly id: string; readonly truncated?: true }

function delivered(store: FormStore, operation: "receive" | "draft", requestId: string): (FormRecord & { truncated?: true }) | null {
  const found = handleOf(store).db.requests.done<Delivered>(operation, requestId);
  return found && { ...store.get(found.value.id), ...(found.value.truncated ? { truncated: true as const } : {}) };
}

function saveHandoff(store: FormStore, operation: "receive" | "draft", requestId: string, title: string, sourceText: string | undefined, patch: { description: string; questions?: readonly FormQuestionInput[] }, truncated?: true): FormRecord & { truncated?: true } {
  const h = handleOf(store);
  return h.atomically(() => {
    h.db.requests.once<Delivered>({ operation, key: requestId, input: null }, () => {
      const created = store.create({ title, source_text: sourceText });
      return { id: store.update(created.id, patch).id, ...(truncated ? { truncated } : {}) };
    });
    return delivered(store, operation, requestId)!;
  });
}

function createOnce(store: FormStore, operation: string, key: string | undefined, input: unknown, create: () => FormRecord): FormRecord {
  const h = handleOf(store);
  return h.atomically(() => madeOnce(h.db.requests, { operation, key, input }, create, id => store.get(id)));
}

function importAnswerFiles(store: FormStore, id: string, files: readonly { readonly name: string; readonly content: string }[], source: Exclude<FormSubmissionSource, "file">) {
  const h = handleOf(store);
  return h.atomically(() => {
    const form = store.get(id);
    assertTakesAnswers(form, source, "import");
    let imported = 0, skipped = 0;
    const rejected: { name: string; reason: string }[] = [];
    for (const file of files) {
      const name = file.name || t.text("form.result.response-word");
      try {
        const parsed = JSON.parse(file.content) as Record<string, unknown>;
        if (parsed.format !== FORM_ANSWER_FORMAT) throw formErrors.invalid("Unrecognized response file format", { key: "form.error.file-format" });
        if (parsed.form_id !== form.id) throw formErrors.invalid("Response belongs to another form", { key: "form.error.file-wrong-form" });
        const answerId = typeof parsed.answer_id === "string" && /^[A-Za-z0-9-]{8,80}$/u.test(parsed.answer_id) ? parsed.answer_id : "";
        if (!answerId) throw formErrors.invalid("Response file has no valid answer ID", { key: "form.error.file-incomplete" });
        const requestId = "file:" + answerId;
        if (h.db.get("SELECT 1 FROM submissions WHERE form_id = ? AND request_id = ?", [id, requestId])) { skipped += 1; continue; }
        // The offline page includes every question, even when an optional answer is empty. Never invent a snapshot or an answer.
        const { questions: snapshot, answers: values } = parsed;
        if (!Number.isSafeInteger(parsed.form_version) || Number(parsed.form_version) < 1 || !isIsoTimestamp(parsed.submitted_at)
          || !Array.isArray(snapshot) || !snapshot.length || !isRecord(values)
          || !snapshot.every(q => isSnapshotQuestion(q) && Object.hasOwn(values, q.id) && typeof values[q.id] === "string")) {
          throw formErrors.invalid("Incomplete response file", { key: "form.error.file-incomplete" });
        }
        const questions = normalizeQuestions(snapshot);
        const answers = normalizeAnswers(questions, values as Record<string, string>);
        const at = new Date(parsed.submitted_at).toISOString();
        h.db.run("INSERT INTO submissions (id, form_id, answers_json, submitted_at, form_version, questions_json, request_id, source) VALUES (?, ?, ?, ?, ?, ?, ?, 'file')",
          [crypto.randomUUID(), id, JSON.stringify(answers), at, Number(parsed.form_version), JSON.stringify(questions.map(questionContent)), requestId]);
        imported += 1;
      } catch (error) {
        rejected.push({ name, reason: error instanceof ActionError && error.text_key
          ? t.text(error.text_key, error.text_args) : t.text("form.error.file-unreadable") });
      }
    }
    if (imported) h.changed?.(id);
    return { imported, skipped, rejected };
  });
}

function buildExportRecord(store: FormStore, id: string): PlacementExport {
  const current = store.get(id);
  const submissions = handleOf(store).db.all("SELECT id, answers_json, submitted_at, form_version, questions_json, request_id, source FROM submissions WHERE form_id = ? ORDER BY rowid", [id])
    .map(row => JSON.stringify(row));
  const { title, description, source_text, status, share_id, questions, created_at, updated_at, version } = current;
  // A move must include child writes which do not advance the parent's edit version.
  const record = { title, description, source_text: source_text ?? null, status, share_id, questions_json: JSON.stringify(questions), created_at, updated_at, version, submissions };
  const revision = sha256Json(record);
  return { subject: { kind: "form", id }, revision, record };
}

function writeCarriedRecord(store: FormStore, record: PlacementRecord, requestId: string, targetId?: string): FormRecord {
  const h = handleOf(store);
  const carried = carriedForm(record);
  if (targetId === undefined) return store.copyDraft(formContent(carried), requestId, null, carried.source_text);
  return h.atomically(() => {
    // An earlier attempt of the same move already put it here: only that exact record is a replay; anything written since is kept (conflict).
    if (h.db.get("SELECT 1 FROM forms WHERE id = ?", [targetId])) {
      if (sameCarriedRecord(buildExportRecord(store, targetId).record, { ...record, title: carried.title, description: carried.description, questions_json: JSON.stringify(carried.questions) },
        { json: ["questions_json"], rows: { submissions: ["answers_json", "questions_json"] } })) return store.get(targetId);
      throw formErrors.conflict("Destination form or responses differ", { key: "form.error.destination-conflict" });
    }
    h.db.run("DELETE FROM submissions WHERE form_id = ?", [targetId]);
    h.db.run("INSERT INTO forms (id, title, description, source_text, status, share_id, questions_json, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [targetId, carried.title, carried.description, carried.source_text ?? null, carried.status, carried.share_id, JSON.stringify(carried.questions), carried.created_at, carried.updated_at, carried.version]);
    for (const row of carried.submissions) {
      h.db.run("INSERT INTO submissions (id, form_id, answers_json, submitted_at, form_version, questions_json, request_id, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [row.id, targetId, row.answers_json, row.submitted_at, row.form_version, row.questions_json, row.request_id, row.source]);
    }
    h.changed?.(targetId);
    return store.get(targetId);
  });
}

function submitAnswers(store: FormStore, id: string, answers: Readonly<Record<string, string>>, requestId: string | undefined, source: Exclude<FormSubmissionSource, "file">): FormSubmissionRecord {
  const h = handleOf(store);
  return h.atomically(() => {
    const form = store.get(id);
    assertTakesAnswers(form, source);
    if (requestId) {
      const existing = h.db.get("SELECT * FROM submissions WHERE form_id = ? AND request_id = ?", [id, requestId]) as SubmissionRow | undefined;
      if (existing) {
        const prior = submissionFromRow(existing);
        const normalized = normalizeAnswers(prior.questions, answers);
        if (Object.keys(normalized).some(key => prior.answers[key] !== normalized[key]))
          throw formErrors.request_conflict("Submission already saved with different answers", { key: "form.error.submission-conflict" });
        return prior;
      }
    }
    const normalized = normalizeAnswers(form.questions, answers);
    const submission: FormSubmissionRecord = { id: crypto.randomUUID(), form_id: id, answers: normalized,
      submitted_at: new Date().toISOString(), form_version: form.version, questions: form.questions.map(questionContent), request_id: requestId ?? null, source };
    h.db.run("INSERT INTO submissions (id, form_id, answers_json, submitted_at, form_version, questions_json, request_id, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [submission.id, id, JSON.stringify(normalized), submission.submitted_at, form.version, JSON.stringify(submission.questions), requestId ?? null, source]);
    h.changed?.(id);
    return submission;
  });
}

/** Whether two questions ask the same thing: position, stamps and the copy marker are not content. */
function sameQuestion(a: FormQuestion, b: FormQuestion): boolean {
  return a.type === b.type && a.title === b.title && a.required === b.required
    && JSON.stringify((a.options ?? []).map(option => [option.id, option.label])) === JSON.stringify((b.options ?? []).map(option => [option.id, option.label]));
}

/**
 * A saved question list on the latest record (decision 70): what another writer added or changed after the read stays, a
 * question both changed is kept twice (the person's, then the other as a marked copy), and every question is stamped.
 */
function mergeQuestions(current: readonly FormQuestion[], input: readonly FormQuestionInput[], readVersion: number | undefined, edited: readonly string[] | undefined, version: number): FormQuestion[] {
  const body = normalizeQuestions(input);
  const fresh = body.filter((_, index) => !input[index]?.id).map(question => question.id);
  const merged = mergeUnseenItems({ server: current, body, readVersion, edited: edited && new Set([...edited, ...fresh]), same: sameQuestion, bothChanged: "keep_both", newId: () => crypto.randomUUID() }).items;
  return stampItems(current, merged.map((question, index) => ({ ...question, order: index + 1 })), version, sameQuestion);
}

function isQuestionContent(q: unknown): q is FixedForm["questions"][number] {
  if (!isRecord(q) || typeof q.title !== "string" || !q.title.trim() || typeof q.required !== "boolean") return false;
  const type = QUESTION_TYPES.find(item => item === q.type);
  if (!type) return false;
  return usesOptions(type)
    ? Array.isArray(q.options) && q.options.every(option => isRecord(option) && typeof option.label === "string" && option.label.trim())
    : q.options === undefined;
}

function isSnapshotQuestion(q: unknown): q is FormQuestionInput & { id: string } {
  return isRecord(q) && typeof q.id === "string" && q.id.length > 0 && isQuestionContent(q)
    && (!q.options || q.options.every(option => "id" in option && typeof option.id === "string" && option.id.length > 0));
}

/** Validate the whole questionnaire before either preview or save. Never copy undeclared fields from a version. */
export function readFixedForm(value: unknown): FixedForm {
  if (!isRecord(value) || typeof value.title !== "string" || typeof value.description !== "string" ||
    !Array.isArray(value.questions) || !value.questions.every(isQuestionContent)) throw formErrors.invalid("Invalid fixed form content", { key: "common.error.invalid" });
  return formContent({ title: value.title, description: value.description, questions: value.questions });
}

function fromRow(row: FormRow, partition: string): FormRecord {
  return {
    id: row.id,
    project_id: partition,
    title: row.title,
    description: row.description,
    ...(row.source_text === null ? {} : { source_text: row.source_text }),
    status: row.status as FormStatus,
    share_id: row.share_id,
    questions: JSON.parse(row.questions_json) as FormQuestion[],
    created_at: row.created_at,
    updated_at: row.updated_at,
    version: row.version,
  };
}

function submissionFromRow(row: SubmissionRow): FormSubmissionRecord {
  return { id: row.id, form_id: row.form_id, request_id: row.request_id, answers: JSON.parse(row.answers_json), submitted_at: row.submitted_at,
    form_version: row.form_version, questions: JSON.parse(row.questions_json) as FormQuestion[], source: row.source as FormSubmissionSource };
}

/**
 * A form takes answers while it is collecting (`published`). A draft, and a form whose collection stopped, take only what
 * the person does at the Host's own page (`preview`): the trial fill, and importing the answer files people sent back.
 * Checked in the submit or import transaction, so a form stopped between the check and the write cannot take the answer.
 */
function assertTakesAnswers(form: FormRecord, source: Exclude<FormSubmissionSource, "file">, how: "submit" | "import" = "submit"): void {
  if (form.status === "published" || source === "preview") return;
  const stopped = form.status === "closed";
  if (source === "fill") throw formErrors.closed(`Fill page submission to a ${form.status} form`,
    { key: stopped ? "form.error.fill-stopped" : "form.error.fill-not-started" });
  const key = how === "import"
    ? stopped ? "form.error.import-stopped" : "form.error.import-not-started"
    : stopped ? "form.error.submit-stopped" : "form.error.submit-not-started";
  throw formErrors.closed(`Cannot ${how} responses to a ${form.status} form as ${source}`, { key });
}

const normalizeTitle = (value: string): string => value.trim();
const stamp = (key: "added_at_version" | "changed_at_version", value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? { [key]: value as number } : {};

function normalizeQuestions(value: readonly FormQuestionInput[]): FormQuestion[] {
  if (!Array.isArray(value)) throw formErrors.invalid("Expected an array of questions", { key: "common.error.invalid" });
  const normalized = value.map((question: FormQuestionInput, index) => {
    const type = question.type && QUESTION_TYPES.includes(question.type) ? question.type : "text";
    const title = String(question.title ?? "").trim() || (tryUiText("form.question.default-title", { n: index + 1 }) ?? `Question ${index + 1}`);
    const options = usesOptions(type)
      ? (question.options ?? []).map((option, optionIndex) => ({
        id: option.id || crypto.randomUUID(),
        label: String(option.label ?? "").trim() || (tryUiText("form.option.default-label", { n: optionIndex + 1 }) ?? `Option ${optionIndex + 1}`),
      }))
      : undefined;
    if (options && new Set(options.map(option => option.id)).size !== options.length) throw formErrors.invalid("Duplicate option ID", { key: "common.error.invalid" });
    return {
      id: question.id || crypto.randomUUID(),
      type,
      title,
      required: Boolean(question.required),
      order: index + 1,
      options,
      ...stamp("added_at_version", question.added_at_version), ...stamp("changed_at_version", question.changed_at_version),
      ...(typeof question.copy_of === "string" && question.copy_of ? { copy_of: question.copy_of } : {}),
    };
  });
  if (new Set(normalized.map(question => question.id)).size !== normalized.length) throw formErrors.invalid("Duplicate question ID", { key: "common.error.invalid" });
  return normalized;
}

function normalizeAnswers(questions: readonly FormQuestion[], answers: Readonly<Record<string, string>>): Record<string, string> {
  const next: Array<[string, string]> = [];
  const ids = new Set(questions.map(question => question.id));
  if (Object.keys(answers).some(key => !ids.has(key))) throw formErrors.invalid("Answer refers to an unknown question", { key: "form.error.questions-changed" });
  for (const question of questions) {
    const value = Object.hasOwn(answers, question.id) ? String(answers[question.id] ?? "").trim() : "";
    if (question.required && !value) {
      throw formErrors.invalid("Missing required answer", { key: "form.fill.missing-required-title", args: { title: question.title } });
    }
    if (value && usesOptions(question.type)) {
      const allowed = new Set((question.options ?? []).map(option => option.label));
      const values = question.type === "multiChoice" ? value.split("\n") : [value];
      if (values.some(item => !allowed.has(item)) || new Set(values).size !== values.length)
        throw formErrors.invalid("Unknown or repeated choice", { key: "form.error.choice-invalid", args: { title: question.title } });
    }
    if (value && question.type === "rating" && !/^[1-5]$/.test(value)) throw formErrors.invalid("Rating outside 1 to 5", { key: "form.error.rating-invalid" });
    if (value && question.type === "date" && !isValidCalendarDate(value))
      throw formErrors.invalid("Invalid calendar date", { key: "form.error.date-invalid" });
    next.push([question.id, value]);
  }
  return Object.fromEntries(next);
}

/** A carried form's record, as `exportRecord` wrote it; its questions and every answer are checked before a row is written. */
function carriedForm(record: PlacementRecord): Omit<FormRecord, "id" | "project_id"> & { submissions: SubmissionRow[] } {
  const { title, description, source_text, status, share_id, questions_json, created_at, updated_at, version, submissions } = record;
  const invalid = () => formErrors.invalid("Invalid form placement record", { key: "common.error.invalid" });
  if (typeof title !== "string" || typeof description !== "string" || source_text !== null && typeof source_text !== "string" || !["draft", "published", "closed"].includes(status as string)
    || share_id !== null && typeof share_id !== "string" || typeof questions_json !== "string" || typeof created_at !== "string" || typeof updated_at !== "string"
    || !Number.isSafeInteger(version) || (version as number) < 1 || !Array.isArray(submissions) || submissions.some(row => typeof row !== "string")) throw invalid();
  const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { throw invalid(); } };
  const rows = (submissions as string[]).map(text => {
    const row = parse(text) as Partial<SubmissionRow> | null;
    if (!row || typeof row.id !== "string" || !row.id || typeof row.answers_json !== "string" || typeof row.submitted_at !== "string"
      || !Number.isSafeInteger(row.form_version) || typeof row.questions_json !== "string" || row.request_id !== null && typeof row.request_id !== "string"
      || !(SUBMISSION_SOURCES as readonly string[]).includes(row.source as string)) throw invalid();
    normalizeAnswers(normalizeQuestions(parse(row.questions_json) as FormQuestionInput[]), parse(row.answers_json) as Record<string, string>);
    return row as SubmissionRow;
  });
  return { title: normalizeTitle(title), description, ...(source_text === null ? {} : { source_text }), status: status as FormStatus, share_id: share_id as string | null,
    questions: normalizeQuestions(parse(questions_json) as FormQuestionInput[]), created_at, updated_at, version: version as number, submissions: rows };
}
