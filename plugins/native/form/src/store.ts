import type { FormCreate, FormImportAnswers, FormSubmit, FormUpdate } from "./action-schema.js";
import { createHash } from "node:crypto";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { finishPage, pageWindow, type ResultAnalysis } from "./pagination.js";
import { ActionError, sameCarriedRecord, type ActionExecutionContext, type DeepReadonly, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  formContent, questionContent, type FixedForm,
  type FormQuestion,
  type FormQuestionInput,
  type FormQuestionType,
  type FormRecord,
  type FormStatus,
  type FormSubmissionRecord,
  type FormSubmissionSource,
} from "./contract.js";
import { isRecord, mergeUnseenItems, stampItems } from "@molis-ai/molis-work-plugin-sdk";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { formErrors } from "./error.js";
import { FORM_ANSWER_FORMAT } from "./fillpage.js";

import { FORM_DATABASE } from "./database.js";
export { FORM_DATABASE };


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

/** What a form holds; a hand-over from another plugin is shaped to fit before it is received. */

const QUESTION_TYPES: readonly FormQuestionType[] = [
  "text", "singleChoice", "multiChoice", "dropdown", "rating", "date",
];

/**
 * The SQL the store runs: its own connection to a partition's `libraries/<plugin_uuid>.db`, or the library the Runtime gives the plugin, inside one write
 * transaction or read-only. Reads are SELECT; writes are INSERT, UPDATE and DELETE.
 */
export interface FormSql {
  get(sql: string, parameters?: readonly FormSqlValue[]): Readonly<Record<string, unknown>> | null | undefined;
  all(sql: string, parameters?: readonly FormSqlValue[]): readonly Readonly<Record<string, unknown>>[];
  run(sql: string, parameters?: readonly FormSqlValue[]): { changes: number | bigint };
}
export type FormSqlValue = string | number | null;

/** Where the actions read and write: reads run on their own; a write waits for the call's authority and is one transaction. */
export interface FormStores {
  readonly ui?: Pick<PluginUiClient, "invalidate">;
  read<T>(run: (store: FormStore) => T): T;
  write<T>(caller: ActionExecutionContext, run: (store: FormStore) => T): Promise<T>;
}

/** Reads and writes on a store opened for each run (`withStore`), by a process with its own connection: tests, maintenance. */
export function ownFormStores(withStore: <T>(run: (store: FormStore) => T) => T): FormStores {
  return { read: withStore, async write(caller, run) { await caller.beforeEffect(); return withStore(run); } };
}

/** One partition's forms: the library is that partition's own, so a record's `project_id` is the partition this store was opened for. */
export class FormStore {
  /** `atomically` runs a write that takes several statements as one: a transaction of its own, or nothing more inside one. */
  constructor(private readonly db: FormSql, readonly partition: string, private readonly atomically: <T>(run: () => T) => T = run => run(), private readonly release: () => void = () => {}, private readonly changed?: (id: string) => void) {}

  recording(changed: (id: string) => void): FormStore {
    return new FormStore(this.db, this.partition, this.atomically, this.release, changed);
  }

  close(): void {
    this.release();
  }

  list(): FormRecord[] {
    const rows = this.rows<FormRow>("SELECT * FROM forms ORDER BY datetime(updated_at) DESC, title COLLATE NOCASE");
    return rows.map(row => fromRow(row, this.partition));
  }

  listPage(request: PageRequest): Page<FormRecord> {
    const { size, after } = pageWindow(request, formErrors.invalid);
    const where = after ? "WHERE (updated_at, id) < (?, ?)" : "";
    const rows = this.rows<FormRow>(`SELECT * FROM forms ${where} ORDER BY updated_at DESC, id DESC LIMIT ?`, [...(after ?? []), size + 1]);
    return finishPage(rows.map(row => fromRow(row, this.partition)), size, row => [row.updated_at, row.id]);
  }

  get(id: string): FormRecord {
    const row = this.db.get("SELECT * FROM forms WHERE id = ?", [id]) as FormRow | undefined;
    if (!row) throw formErrors.not_found("Form not found", { key: "form.error.not-found" });
    return fromRow(row, this.partition);
  }

  createOnce(title: string, requestId?: string): FormRecord {
    return this.once(requestId && "create:" + requestId, null, () => this.create({ title }));
  }

  create(input: FormCreate & Pick<FormRecord, "source_text">): FormRecord {
    return this.newDraft({ title: normalizeTitle(input.title ?? ""), description: "", questions: [] }, input.source_text);
  }

  private newDraft(content: FixedForm, sourceText?: string): FormRecord {
    const now = new Date().toISOString();
    const record: FormRecord = {
      id: crypto.randomUUID(),
      project_id: this.partition,
      title: content.title,
      description: content.description,
      ...(sourceText === undefined ? {} : { source_text: sourceText }),
      status: "draft",
      share_id: null,
      questions: stampItems([], normalizeQuestions(content.questions), 1, sameQuestion),
      created_at: now,
      updated_at: now,
      version: 1,
    };
    this.db.run("INSERT INTO forms (id, title, description, source_text, status, share_id, questions_json, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [record.id, record.title, record.description, record.source_text ?? null, record.status, record.share_id,
      JSON.stringify(record.questions), record.created_at, record.updated_at, record.version]);
    this.changed?.(record.id);
    return record;
  }

  update(id: string, patch: DeepReadonly<Omit<FormUpdate, "id">>): FormRecord {
    const current = this.get(id);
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
    const result = this.db.run("UPDATE forms SET title = ?, description = ?, questions_json = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?", [next.title, next.description, JSON.stringify(next.questions), next.updated_at, next.version, id, current.version]);
    if (result.changes !== 1) throw formErrors.conflict("Form changed before saving", { key: "form.error.conflict" });
    this.changed?.(id);
    return next;
  }

  publish(id: string): FormRecord {
    const current = this.get(id);
    if (current.questions.some(question => usesOptions(question.type) && (question.options?.length ?? 0) < 2)) {
      throw formErrors.invalid("A choice question needs at least two options", { key: "form.error.options-required" });
    }
    if (current.status === "published" && current.share_id) return current;
    const share_id = current.share_id ?? crypto.randomUUID().slice(0, 12);
    const next: FormRecord = {
      ...current,
      status: "published",
      share_id,
      updated_at: new Date().toISOString(),
      version: current.version + 1,
    };
    const result = this.db.run("UPDATE forms SET status = ?, share_id = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?", [next.status, next.share_id, next.updated_at, next.version, id, current.version]);
    if (result.changes !== 1) throw formErrors.conflict("Form changed before collection started", { key: "form.error.changed" });
    this.changed?.(id);
    return next;
  }

  received(requestId: string): (FormRecord & { truncated?: true }) | null {
    const prior = this.db.get("SELECT target_id, truncated FROM form_copies WHERE request_id = ?", ["receive:" + requestId]);
    return prior ? { ...this.get(String(prior.target_id)), ...(prior.truncated ? { truncated: true as const } : {}) } : null;
  }

  /** A paid answer still awaiting questions stays editable, separate from completed workflow deliveries. */
  handoffDraft(requestId: string): (FormRecord & { truncated?: true }) | null {
    const row = this.db.get("SELECT target_id, truncated FROM form_copies WHERE request_id = ?", ["draft:" + requestId]);
    return row ? { ...this.get(String(row.target_id)), ...(row.truncated ? { truncated: true as const } : {}) } : null;
  }

  /** Once the person supplies questions, later edits must not turn a delivered request back into a failed one. */
  confirmHandoff(requestId: string): FormRecord {
    return this.atomically(() => {
      const prior = this.received(requestId);
      if (prior) return prior;
      const draft = this.handoffDraft(requestId);
      if (!draft?.questions.length) throw formErrors.conflict("Handoff draft is missing or has no questions", { key: "form.error.handoff-changed" });
      this.db.run("UPDATE form_copies SET request_id = ? WHERE request_id = ?", ["receive:" + requestId, "draft:" + requestId]);
      return draft;
    });
  }

  keepHandoffDraft(requestId: string, title: string, sourceText: string, reply: string, truncated?: true): FormRecord & { truncated?: true } {
    return this.atomically(() => {
      const prior = this.handoffDraft(requestId);
      if (prior) return prior;
      const created = this.create({ title, source_text: sourceText });
      const draft = this.update(created.id, { description: reply });
      this.db.run("INSERT INTO form_copies (request_id, target_id, created_at, truncated) VALUES (?, ?, ?, ?)", ["draft:" + requestId, draft.id, draft.updated_at, truncated ? 1 : 0]);
      return truncated ? { ...draft, truncated } : draft;
    });
  }

  /** One delivery makes one form, holding its source separately from the questions. */
  receive(requestId: string, title: string, questions: readonly FormQuestionInput[], description = "", sourceText?: string, truncated?: true): FormRecord & { truncated?: true } {
    return this.atomically(() => {
      const prior = this.received(requestId);
      if (prior) return prior;
      const created = this.create({ title, source_text: sourceText });
      const filled = this.update(created.id, { questions, description });
      this.db.run("INSERT INTO form_copies (request_id, target_id, created_at, truncated) VALUES (?, ?, ?, ?)", ["receive:" + requestId, filled.id, filled.updated_at, truncated ? 1 : 0]);
      return truncated ? { ...filled, truncated } : filled;
    });
  }

  /** Stop collecting: the fill page says so and takes no more answers; answers already in stay. */
  closeCollection(id: string): FormRecord {
    const current = this.get(id);
    if (current.status === "closed") return current;
    const next: FormRecord = { ...current, status: "closed", updated_at: new Date().toISOString(), version: current.version + 1 };
    const result = this.db.run("UPDATE forms SET status = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?", [next.status, next.updated_at, next.version, id, current.version]);
    if (result.changes !== 1) throw formErrors.conflict("Form changed before collection stopped", { key: "form.error.changed" });
    this.changed?.(id);
    return next;
  }

  /**
   * Answer files people sent back from the exported fill page. Each file is untrusted: it must name this form, carry
   * its own question snapshot and valid answers. The same answer imported twice counts once.
   *
   * `source` is who imports, in the words of a submission's source: the person at the Host's own page (`preview`, the
   * default) or the audience that called. Whoever imports, what comes in is recorded as `file`. While the form is not
   * collecting, only the person imports; any other caller is refused as a whole, before a file is read.
   */
  importAnswers(id: string, files: Readonly<FormImportAnswers["files"]>,
    options: { source?: Exclude<FormSubmissionSource, "file"> } = {}): { imported: number; skipped: number; rejected: { name: string; reason: string }[] } {
    return this.atomically(() => {
      const form = this.get(id);
      assertTakesAnswers(form, options.source ?? "preview", "import");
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
          if (this.db.get("SELECT 1 FROM submissions WHERE form_id = ? AND request_id = ?", [id, requestId])) { skipped += 1; continue; }
          const questions = normalizeQuestions(Array.isArray(parsed.questions) ? parsed.questions as FormQuestionInput[] : []);
          const answers = normalizeAnswers(questions, (parsed.answers && typeof parsed.answers === "object" ? parsed.answers : {}) as Record<string, string>);
          const at = typeof parsed.submitted_at === "string" && Number.isFinite(Date.parse(parsed.submitted_at)) ? new Date(parsed.submitted_at).toISOString() : new Date().toISOString();
          if (!Number.isSafeInteger(parsed.form_version) || Number(parsed.form_version) < 1) throw formErrors.invalid("Response file has no valid form version", { key: "form.error.file-incomplete" });
          const version = Number(parsed.form_version);
          this.db.run("INSERT INTO submissions (id, form_id, answers_json, submitted_at, form_version, questions_json, request_id, source) VALUES (?, ?, ?, ?, ?, ?, ?, 'file')", [crypto.randomUUID(), id, JSON.stringify(answers), at, version, JSON.stringify(questions.map(questionContent)), requestId]);
          imported += 1;
        } catch (error) {
          rejected.push({ name, reason: error instanceof ActionError && error.text_key
            ? t.text(error.text_key, error.text_args) : t.text("form.error.file-unreadable") });
        }
      }
      if (imported) this.changed?.(id);
      return { imported, skipped, rejected };
    });
  }

  /**
   * One form as the record placement carries to another partition (`placement.export`): its questions, whether it collects, and every
   * answer people gave it. The platform carries fixed versions separately.
   */
  exportRecord(id: string): PlacementExport {
    const current = this.get(id);
    const submissions = this.db.all("SELECT id, answers_json, submitted_at, form_version, questions_json, request_id, source FROM submissions WHERE form_id = ? ORDER BY rowid", [id])
      .map(row => JSON.stringify(row));
    const { title, description, source_text, status, share_id, questions, created_at, updated_at, version } = current;
    // A move must include child writes which do not advance the parent's edit version.
    const record = { title, description, source_text: source_text ?? null, status, share_id, questions_json: JSON.stringify(questions), created_at, updated_at, version, submissions };
    const revision = createHash("sha256").update(JSON.stringify(record)).digest("hex");
    return { subject: { kind: "form", id }, revision, record };
  }

  /**
   * Writes a carried form here (`placement.put`). With `targetId` (a move) it keeps its id, version, sharing and answers, replacing what an
   * earlier attempt of the same move put; without (a copy) it is a new draft of the same questions with no answers, and the same request
   * makes the same one.
   */
  putRecord(record: PlacementRecord, requestId: string, targetId?: string): FormRecord {
    const carried = carriedForm(record);
    if (targetId === undefined) return this.copyDraft(formContent(carried), requestId, null, carried.source_text);
    return this.atomically(() => {
      // An earlier attempt of the same move already put it here: only that exact record is a replay; anything written since is kept (conflict).
      if (this.db.get("SELECT 1 FROM forms WHERE id = ?", [targetId])) {
        // Compared with what this put would write (its own normalizing included), so a retry of the same move is found the same.
        if (sameCarriedRecord(this.exportRecord(targetId).record, { ...record, title: carried.title, description: carried.description, questions_json: JSON.stringify(carried.questions) })) return this.get(targetId);
        throw formErrors.conflict("Destination form or responses differ", { key: "form.error.destination-conflict" });
      }
      this.db.run("DELETE FROM submissions WHERE form_id = ?", [targetId]);
      this.db.run("INSERT INTO forms (id, title, description, source_text, status, share_id, questions_json, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [targetId, carried.title, carried.description, carried.source_text ?? null, carried.status, carried.share_id, JSON.stringify(carried.questions), carried.created_at, carried.updated_at, carried.version]);
      for (const row of carried.submissions) {
        this.db.run("INSERT INTO submissions (id, form_id, answers_json, submitted_at, form_version, questions_json, request_id, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          [row.id, targetId, row.answers_json, row.submitted_at, row.form_version, row.questions_json, row.request_id, row.source]);
      }
      this.changed?.(targetId);
      return this.get(targetId);
    });
  }

  /** New question and option IDs, no submissions or collection state. Only a direct placement copy carries the author's handoff. */
  copyDraft(content: FixedForm, requestId: string | undefined, versionUuid: string | null, sourceText?: string): FormRecord {
    const key = requestId && (versionUuid ? "continue:" : "copy:") + requestId;
    return this.once(key, versionUuid, () => this.newDraft(content, sourceText));
  }

  private once(key: string | undefined, versionUuid: string | null, create: () => FormRecord): FormRecord {
    return this.atomically(() => {
      if (!key) return create();
      const prior = this.db.get("SELECT target_id, version_uuid FROM form_copies WHERE request_id = ?", [key]);
      if (prior) {
        if (prior.version_uuid !== versionUuid) throw formErrors.request_conflict("Copy request already used for another form version", { key: "form.error.copy-conflict" });
        return this.get(String(prior.target_id));
      }
      const copy = create();
      this.db.run("INSERT INTO form_copies (request_id, version_uuid, target_id, created_at) VALUES (?, ?, ?, ?)", [key, versionUuid, copy.id, copy.created_at]);
      return copy;
    });
  }

  /** Lets a form that went to another partition go from here (`placement.remove`), with its answers, only while it is still the version carried. */
  removeCarried(id: string, revision: string): boolean {
    return this.atomically(() => {
      const row = this.db.get("SELECT version FROM forms WHERE id = ?", [id]);
      if (!row) return false;
      if (this.exportRecord(id).revision !== revision) throw formErrors.conflict("Form changed during the move", { key: "form.error.changed" });
      this.db.run("DELETE FROM submissions WHERE form_id = ?", [id]);
      const removed = this.db.run("DELETE FROM forms WHERE id = ? AND version = ?", [id, row.version as number]).changes === 1;
      if (removed) this.changed?.(id);
      return removed;
    });
  }

  delete(id: string): void {
    this.atomically(() => {
      this.get(id);
      this.db.run("DELETE FROM submissions WHERE form_id = ?", [id]);
      this.db.run("DELETE FROM forms WHERE id = ?", [id]);
      this.changed?.(id);
    });
  }

  generateQuestions(id: string, prompt: string): FormRecord {
    const current = this.get(id);
    const title = prompt.trim() || (tryUiText("form.question.default-answer-prompt") ?? "Please enter your answer");
    const question: FormQuestion = {
      id: crypto.randomUUID(),
      type: "text",
      title,
      required: false,
      order: current.questions.length + 1,
    };
    return this.update(id, { questions: [...current.questions, question] });
  }

  submit(id: string, answers: FormSubmit["answers"],
    options: { requestId?: FormSubmit["request_id"]; source?: Exclude<FormSubmissionSource, "file"> } = {}): FormSubmissionRecord {
    return this.atomically(() => {
      const form = this.get(id);
      const source = options.source ?? "preview";
      assertTakesAnswers(form, source);
      if (options.requestId) {
        const existing = this.db.get("SELECT * FROM submissions WHERE form_id = ? AND request_id = ?", [id, options.requestId]) as SubmissionRow | undefined;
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
        submitted_at: new Date().toISOString(), form_version: form.version, questions: form.questions.map(questionContent), request_id: options.requestId ?? null, source };
      this.db.run("INSERT INTO submissions (id, form_id, answers_json, submitted_at, form_version, questions_json, request_id, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [submission.id, id, JSON.stringify(normalized), submission.submitted_at, form.version, JSON.stringify(submission.questions), options.requestId ?? null, source]);
      this.changed?.(id);
      return submission;
    });
  }

  listSubmissions(id: string): FormSubmissionRecord[] {
    this.get(id);
    const rows = this.rows<SubmissionRow>("SELECT * FROM submissions WHERE form_id = ? ORDER BY datetime(submitted_at) DESC", [id]);
    return rows.map(submissionFromRow);
  }

  submissionPage(id: string, request: PageRequest): Page<FormSubmissionRecord> & { analysis: ResultAnalysis } {
    const { size, after } = pageWindow(request, formErrors.invalid);
    this.get(id);
    const where = after ? "AND (submitted_at, id) < (?, ?)" : "";
    const rows = this.rows<SubmissionRow>(`SELECT * FROM submissions WHERE form_id = ? ${where} ORDER BY submitted_at DESC, id DESC LIMIT ?`,
      [id, ...(after ?? []), size + 1]);
    const page = finishPage(rows.map(submissionFromRow), size, row => [row.submitted_at, row.id]);
    if (after) return { ...page, analysis: this.countSubmissions(id) };
    const sources = this.db.all("SELECT source, COUNT(*) AS count FROM submissions WHERE form_id = ? GROUP BY source", [id])
      .map(row => ({ source: String(row.source), count: Number(row.count) }));
    // Interpret each answer using the question saved with it. Text is counted here and read only on the requested page.
    const answers = this.db.all(`SELECT a.key AS question_id, q.value ->> 'type' AS question_type, q.value ->> 'title' AS title,
        CASE WHEN q.value ->> 'type' IN ('text','date') THEN '' ELSE a.value END AS bucket, COUNT(*) AS count
        FROM submissions s, json_each(s.answers_json) a JOIN json_each(s.questions_json) q ON a.key = q.value ->> 'id'
        WHERE s.form_id = ? AND a.value <> '' GROUP BY question_id, question_type, title, bucket`, [id])
      .map(row => ({ question_id: String(row.question_id), type: row.question_type as FormQuestionType, title: String(row.title),
        value: String(row.bucket), count: Number(row.count) }));
    return { ...page, analysis: { form_id: id, submission_count: sources.reduce((sum, row) => sum + row.count, 0), statistics: { sources, answers } } };
  }

  analyze(id: string): { form_id: string; submission_count: number } {
    this.get(id);
    return this.countSubmissions(id);
  }

  /** The one cast from the SQL rows to this store's row shapes: the columns are the schema's. */
  private rows<Row extends FormRow | SubmissionRow>(sql: string, parameters?: readonly FormSqlValue[]): Row[] {
    return this.db.all(sql, parameters) as unknown as Row[];
  }

  private countSubmissions(id: string) {
    const row = this.db.get("SELECT COUNT(*) AS count FROM submissions WHERE form_id = ?", [id]) as { count: number };
    return { form_id: id, submission_count: Number(row.count) };
  }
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
  // A question sent without an id is new: the id the store gives it counts as edited.
  const fresh = body.filter((_, index) => !input[index]?.id).map(question => question.id);
  const merged = mergeUnseenItems({ server: current, body, readVersion, edited: edited && new Set([...edited, ...fresh]), same: sameQuestion, bothChanged: "keep_both", newId: () => crypto.randomUUID() }).items;
  return stampItems(current, merged.map((question, index) => ({ ...question, order: index + 1 })), version, sameQuestion);
}

/** Validate the whole questionnaire before either preview or save. Never copy undeclared fields from a version. */
export function readFixedForm(value: unknown): FixedForm {
  const question = (q: unknown): q is FixedForm["questions"][number] => {
    if (!isRecord(q) || typeof q.title !== "string" || !q.title.trim() || typeof q.required !== "boolean") return false;
    const type = QUESTION_TYPES.find(type => type === q.type);
    if (!type) return false;
    return usesOptions(type)
      ? Array.isArray(q.options) && q.options.every(option => isRecord(option) && typeof option.label === "string" && option.label.trim())
      : q.options === undefined;
  };
  if (!isRecord(value) || typeof value.title !== "string" || typeof value.description !== "string" ||
    !Array.isArray(value.questions) || !value.questions.every(question)) throw formErrors.invalid("Invalid fixed form content", { key: "common.error.invalid" });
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
 * the person does at the Host's own page (`preview`): the trial fill, and importing the answer files people sent back,
 * which the page promises still works after collection stops. The fill page is for collecting, and what an agent, an
 * external tool, a workflow or a plugin submits or imports is refused until the person starts collecting. Checked in the
 * submit or import transaction, so a form that is stopped between the check and the write cannot take the answer.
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

function normalizeTitle(value: string): string {
  return value.trim();
}

function usesOptions(type: FormQuestionType): boolean {
  return type === "singleChoice" || type === "multiChoice" || type === "dropdown";
}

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
      // A carried or stored list keeps its stamps; a save restamps through `stampItems`.
      ...stamp("added_at_version", question.added_at_version), ...stamp("changed_at_version", question.changed_at_version),
      ...(typeof question.copy_of === "string" && question.copy_of ? { copy_of: question.copy_of } : {}),
    };
  });
  if (new Set(normalized.map(question => question.id)).size !== normalized.length) throw formErrors.invalid("Duplicate question ID", { key: "common.error.invalid" });
  return normalized;
}

function normalizeAnswers(
  questions: readonly FormQuestion[],
  answers: Readonly<Record<string, string>>,
): Record<string, string> {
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
    if (value && question.type === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value))
      throw formErrors.invalid("Invalid calendar date", { key: "form.error.date-invalid" });
    next.push([question.id, value]);
  }
  return Object.fromEntries(next);
}

const SUBMISSION_SOURCES: readonly string[] = ["preview", "fill", "file", "agent", "mcp", "workflow", "plugin"];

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
      || !SUBMISSION_SOURCES.includes(row.source as string)) throw invalid();
    normalizeAnswers(normalizeQuestions(parse(row.questions_json) as FormQuestionInput[]), parse(row.answers_json) as Record<string, string>);
    return row as SubmissionRow;
  });
  return { title: normalizeTitle(title), description, ...(source_text === null ? {} : { source_text }), status: status as FormStatus, share_id: share_id as string | null,
    questions: normalizeQuestions(parse(questions_json) as FormQuestionInput[]), created_at, updated_at, version: version as number, submissions: rows };
}
