import { createHash } from "node:crypto";
import { OVERVIEW_TABLE, type OverviewBackgroundTaskRow, type PluginDatabaseTransaction, type PluginSyncClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ActionError, defineBackgroundTasksAction, finishMappedPage, madeOnce, overviewRows, parseJsonTupleCursor, sha256Json, type BackgroundTask, type BackgroundTaskCollection, type OverviewRowsWriter } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { IMAGES_PAGE_SIZE } from "./constants.js";
import { IMAGES_PLUGIN_ID, imageJobFailure, type GeneratedImage, type ImageJob, type ImageJobFailure, type ImageJobStatus } from "./contract.js";
import { IMAGES_DATABASE } from "./declarations.js";
import { imagesErrors } from "./providers.js";
import { portableColumns, type PortableImage } from "./replication.js";

export { IMAGES_DATABASE };

export const INTERRUPTED: ImageJobFailure = "interrupted";

const copyRevision = (prompt: string) => createHash("sha256").update(prompt).digest("hex");
export const copyConflict = () => new ActionError("actions.conflict", "The copy request was already used for a different version", { text_key: "common.error.conflict" });
const generationConflict = () => imagesErrors.request_conflict("Image generation request ID reused with different input", { key: "images.error.generation-conflict" });
type Row = Record<string, unknown>;

const FAILURE_KEYS = {
  interrupted: "images.failure.interrupted",
  timeout: "images.failure.timeout",
  no_image: "images.failure.no_image",
  invalid_image: "images.failure.invalid_image",
  connection_changed: "images.failure.connection_changed",
  provider_failed: "images.failure.provider_failed",
  runtime_unavailable: "images.failure.runtime_unavailable",
  failed: "images.failure.failed",
} as const satisfies Record<ImageJobFailure, string>;

/**
 * Images' part of the table of background tasks (specs/work-line §6, WLN-39): a generation still waiting on the vendor is a task the
 * person can see and stop from the panel. The rows come from the job records the page reads; stopping is the page's own
 * 「停止本机等待」, as Images' own action. A generation runs on its own once started, so every row reports to the Assistant
 * (`reports_to`, PWA-155): one that ended stays in the table for `ENDED_SHOWN_MS`, long enough for the Assistant to tell the person
 * once; a job a conversation started and follows is that conversation's, and the Assistant does not tell it again. A job the
 * person stopped is not news. After that a finished job is a record on the page, not a task.
 */
export const imagesBackgroundTasks = defineBackgroundTasksAction("images.background.tasks", ["image_job"], "图片生成任务", ["images:read"]);

/** How long a deleted job can be brought back, with its files. */
export const DELETED_KEPT_MS = 30 * 24 * 60 * 60_000;

/** How long a generation that ended is still a row of the table. */
export const ENDED_SHOWN_MS = 10 * 60_000;

export function imagesBackgroundTasksOf(jobs: readonly ImageJob[], now = Date.now()): BackgroundTaskCollection {
  const title = uiText.text("images.page.title");
  const open = { kind: "surface", surface: IMAGES_PLUGIN_ID, id: null, title, label: uiText.text("images.background.open") } as const;
  const row = (job: ImageJob, rest: Pick<BackgroundTask, "state" | "step" | "details" | "commands" | "updated_at">): BackgroundTask => ({
    subject: { kind: "image_job", id: job.id }, title: job.prompt, waiting: false, started_at: job.created_at, executor: { kind: "plugin", label: title },
    serves: [], scope: "project", decisions: [], open, reports_to: "assistant", ...rest,
  });
  const ended = (job: ImageJob) => job.finished_at !== null && now - Date.parse(job.finished_at) <= ENDED_SHOWN_MS;
  return {
    source: { surface: IMAGES_PLUGIN_ID, title, icon: "image" },
    tasks: jobs.flatMap((job): BackgroundTask[] => {
      if (job.status === "running") {
        return [row(job, {
          state: "generating", updated_at: job.created_at, step: { text: uiText.text("images.background.generating", { model: job.model }) }, details: [],
          commands: [{ role: "stop", action: { capability_id: "images.jobs.cancel" }, input: { id: job.id }, summary: uiText.text("images.background.stop-summary") }],
        })];
      }
      if (job.status === "succeeded" && ended(job)) {
        return [row(job, { state: "done", updated_at: job.finished_at!, step: { text: uiText.text("images.background.done", { count: job.images.length }) }, details: [], commands: [] })];
      }
      if ((job.status === "failed" || job.status === "interrupted") && ended(job)) {
        return [row(job, { state: "failed", updated_at: job.finished_at!, step: { text: uiText.text("images.background.failed") }, details: job.error ? [{ text: uiText.text(FAILURE_KEYS[job.error]) }] : [], commands: [] })];
      }
      return [];
    }),
  };
}

/**
 * Images' rows in the platform's overview table (specs/unified-partition-plugins §6.1, V17, batch 108): one `background_task` row per
 * generation the Home's list of background work shows, written in the same transaction as the job. A running generation is under way; one
 * that ended stays a row for {@link ENDED_SHOWN_MS}, long enough for the personal assistant to tell the person once (`reports_to`), then
 * goes the next time Images writes a row. A stopped one is not news and has no row. The step words and the stop command are read on the page.
 */
export function imagesOverviewRow(job: ImageJob, now = Date.now()): OverviewBackgroundTaskRow | null {
  const open = { surface: IMAGES_PLUGIN_ID, id: job.id }, title = job.prompt.trim() || job.model;
  if (job.status === "running") return { row_id: job.id, title, state: "generating", waiting: false, started_at: job.created_at, updated_at: job.created_at, reports_to: "assistant", open };
  if (job.finished_at === null || now - Date.parse(job.finished_at) > ENDED_SHOWN_MS) return null;
  if (job.status === "succeeded") return { row_id: job.id, title, state: "done", waiting: false, started_at: job.created_at, updated_at: job.finished_at, reports_to: "assistant", open };
  if (job.status === "failed" || job.status === "interrupted") return { row_id: job.id, title, state: "failed", waiting: false, started_at: job.created_at, updated_at: job.finished_at, reports_to: "assistant", open };
  return null;
}

/** Writes (or removes) the row of `job` in the transaction `db` belongs to, and drops the rows of generations that ended too long ago. */
function writeImagesOverview(db: OverviewRowsWriter, job: ImageJob, now = Date.now()): void {
  db.run(`DELETE FROM ${OVERVIEW_TABLE} WHERE kind = 'background_task' AND state IN ('done', 'failed') AND updated_at < ?`, [new Date(now - ENDED_SHOWN_MS).toISOString()]);
  const row = imagesOverviewRow(job, now), rows = overviewRows(db);
  if (!row) {
    rows.remove("background_task", job.id);
    return;
  }
  rows.upsert("background_task", row);
}

const invalidCursor = (): never => {
  throw imagesErrors.invalid("Invalid image page cursor", { key: "common.error.invalid" });
};

function pagePosition(cursor: string): [string, string] {
  return parseJsonTupleCursor(cursor, ["string", "string"], invalidCursor) ?? invalidCursor();
}

/**
 * Queries are side-effect free; the Runtime owns transaction and authority checks. The library is one partition's (batch 108): every job in it
 * is that partition's, so no query filters by project, and a job's `project_id` is the partition it is read in.
 */
export class ImagesStore {
  constructor(
    private readonly db: PluginDatabaseTransaction,
    private readonly partition: string,
    private readonly sync?: PluginSyncClient,
    private readonly changedJobs?: string[],
  ) {}

  recoverInterrupted(): void {
    const running = (this.db.all("SELECT id FROM jobs WHERE status = 'running'") as Row[]).map(row => String(row.id));
    this.db.run("UPDATE jobs SET status = 'interrupted', error = ?, finished_at = ? WHERE status = 'running'",
      [INTERRUPTED, new Date().toISOString()]);
    for (const id of running) {
      const job = this.findJob(id);
      if (job) this.recordJobChange(job);
    }
  }

  referencedFiles(): Set<string> {
    return new Set(this.db.all("SELECT images_json FROM jobs UNION ALL SELECT json_extract(job_json, '$.images_json') FROM deleted_jobs").flatMap(row =>
      (JSON.parse(String(row.images_json)) as GeneratedImage[]).map(image => image.filename)));
  }

  /** Lets go of the jobs deleted too long ago; their files are then no job's (`referencedFiles`). */
  purgeDeleted(now = Date.now()): void {
    this.db.run("DELETE FROM deleted_jobs WHERE deleted_at < ?", [now - DELETED_KEPT_MS]);
  }

  hasJobs(): boolean {
    return !!this.db.get("SELECT 1 FROM jobs LIMIT 1");
  }

  listJobs(): ImageJob[] {
    return (this.db.all("SELECT * FROM jobs ORDER BY created_at DESC, rowid DESC") as Row[]).map(row => this.jobFromRow(row));
  }

  historyPage({ cursor, page_size = IMAGES_PAGE_SIZE }: PageRequest): Page<ImageJob> {
    const position = cursor == null ? [] : pagePosition(cursor);
    const where = position.length ? "WHERE (created_at, id) < (?, ?)" : "";
    const rows = this.db.all(`SELECT * FROM jobs ${where} ORDER BY created_at DESC, id DESC LIMIT ?`, [...position, Math.min(page_size + 1, Number.MAX_SAFE_INTEGER)]);
    return finishMappedPage(rows, page_size, row => [String(row.created_at), String(row.id)], row => this.jobFromRow(row));
  }

  /** A job by id alone: a partition's library holds only that partition's jobs. */
  findJob(id: string): ImageJob | null {
    const row = this.db.get("SELECT * FROM jobs WHERE id = ?", [id]) as Row | undefined;
    return row ? this.jobFromRow(row) : null;
  }

  getJob(id: string): ImageJob {
    const job = this.findJob(id);
    if (!job) throw imagesErrors.not_found("Image job not found", { key: "images.error.job-not-found" });
    return job;
  }

  deleteJob(snapshot: ImageJob, retained?: { spaceId: string; images: PortableImage[]; authorize(): void }, readRevision?: string): { job: ImageJob; deleted_at: number } {
    const { id } = snapshot, job = this.getJob(id), deleted_at = Date.now();
    if (job.status === "running") throw imagesErrors.running("Cannot delete a running image job", { key: "images.error.running" });
    if (JSON.stringify(job) !== JSON.stringify(snapshot) || (readRevision !== undefined && job.revision !== readRevision)) {
      throw imagesErrors.request_conflict("Image job changed before deletion", { key: "images.error.job-changed" });
    }
    if (retained) {
      if (!this.sync) throw imagesErrors.invalid("Image retention requires personal sync", { key: "common.error.invalid" });
      retained.authorize();
      this.sync.retain("saved_images", this.db, JSON.stringify([job.project_id, "image", job.id]), {
        format: 1, spaceId: retained.spaceId, project: { id: job.project_id, title: job.project_id },
        record: Object.fromEntries(portableColumns.map(key => [key, job[key]])), images: retained.images,
      });
    }
    this.db.run("INSERT OR REPLACE INTO deleted_jobs (id, deleted_at, job_json) VALUES (?, ?, ?)", [id, deleted_at, JSON.stringify(this.db.get("SELECT * FROM jobs WHERE id = ?", [id]))]);
    const result = this.db.run("DELETE FROM jobs WHERE id = ? AND status != 'running'", [id]);
    if (Number(result.changes) !== 1) throw imagesErrors.running("Conditional image job deletion did not remove one row", { key: "images.error.running" });
    overviewRows(this.db).remove("background_task", id);
    return { job, deleted_at };
  }

  /** Brings back a job as it was deleted then, unless its ID or its request is another job's by now. */
  restoreJob(id: string, deletedAt: number): ImageJob {
    const kept = this.db.get("SELECT job_json FROM deleted_jobs WHERE id = ? AND deleted_at = ?", [id, deletedAt]);
    const row = kept && JSON.parse(String(kept.job_json)) as Row;
    if (!row || this.db.get("SELECT 1 FROM jobs WHERE id = ? OR request_id = ?", [id, String(row.request_id)])) {
      throw imagesErrors.request_conflict("The deleted job is no longer kept, or another took its place", { key: "images.error.undo-changed" });
    }
    const job = this.jobFromRow(row);
    this.insert(job, String(row.input_hash));
    this.db.run("DELETE FROM deleted_jobs WHERE id = ?", [id]);
    return job;
  }

  findRequest(requestId: string, inputHash: string): ImageJob | null {
    const row = this.db.get("SELECT * FROM jobs WHERE request_id = ?", [requestId]) as Row | undefined;
    if (!row) return null;
    if (row.input_hash !== inputHash) throw generationConflict();
    return this.jobFromRow(row);
  }

  insertJob(job: ImageJob, inputHash: string, live: readonly string[]): ImageJob | null {
    const existing = this.findRequest(job.request_id, inputHash);
    if (existing) return existing;
    // A deleted job still represents a request the provider may have charged for. Keep only digests and the ID in the local receipt.
    const receipt = this.db.requests.once({
      operation: "images.jobs.start", key: sha256Json(job.request_id), input: inputHash, reused: generationConflict,
    }, () => {
      const count = Number(this.db.get("SELECT COUNT(*) AS count FROM jobs WHERE status = 'running' AND id IN (SELECT value FROM json_each(?))", [JSON.stringify(live)])?.count);
      if (count >= 2) throw imagesErrors.busy("Image job concurrency limit reached", { key: "images.error.busy", args: { count } });
      this.insert(job, inputHash);
      return job.id;
    });
    if (receipt.again) throw imagesErrors.request_unavailable("The original generation record is no longer available", { key: "images.error.generation-unavailable" });
    return null;
  }

  /** A copy never enters the runner queue. The transaction checks for a replay before creating a local file. */
  saveCopy(id: string, content: Pick<ImageJob, "prompt" | "size" | "aspect_ratio">, versionUuid?: string, picture?: () => GeneratedImage): ImageJob {
    return madeOnce(this.db.requests, {
      operation: "images.continue", key: versionUuid ? id : undefined,
      input: { version_uuid: versionUuid, kind: picture ? "generated_image" : "image_job" }, reused: copyConflict,
    }, () => {
      // A matching ID alone (for instance, after sync) is not evidence that this request made the copy.
      if (this.findJob(id)) throw copyConflict();
      const job: ImageJob = {
        id, project_id: this.partition, request_id: `saved:${id}`, connection_id: "", connection_name: "",
        api_format: "", model: "", prompt: content.prompt, size: content.size, aspect_ratio: content.aspect_ratio,
        status: "saved", revision: copyRevision(content.prompt), images: picture ? [picture()] : [], error: "", created_at: new Date().toISOString(), finished_at: null,
      };
      this.insert(job, "");
      return job;
    }, savedId => {
      const job = this.getJob(savedId);
      if (job.status !== "saved" || job.images.length !== (picture ? 1 : 0)) throw copyConflict();
      return job;
    });
  }

  /** `before`: what it said, when the edit changed it. */
  editCopy(id: string, prompt: string, readRevision?: string): { job: ImageJob; before?: string } {
    const job = this.getJob(id);
    if (job.status !== "saved") throw imagesErrors.invalid("Only saved image copies are editable", { key: "images.error.copy-required" });
    if (job.prompt === prompt) return { job };
    if (readRevision !== undefined && job.revision !== readRevision) {
      throw imagesErrors.request_conflict("Image copy changed before editing", { key: "images.error.copy-changed" });
    }
    this.db.run("UPDATE jobs SET prompt = ? WHERE id = ?", [prompt, id]);
    this.changedJobs?.push(id);
    return { job: { ...job, prompt, revision: copyRevision(prompt) }, before: job.prompt };
  }

  /** Puts a copy's earlier words back while it still says what the edit left; `unchanged` compares that. */
  restoreCopy(id: string, prompt: string, unchanged: (job: ImageJob) => boolean): ImageJob {
    const job = this.getJob(id);
    if (job.status !== "saved" || !unchanged(job)) throw imagesErrors.request_conflict("The copy changed after that edit", { key: "images.error.undo-changed" });
    this.db.run("UPDATE jobs SET prompt = ? WHERE id = ?", [prompt, id]);
    this.changedJobs?.push(id);
    return { ...job, prompt, revision: copyRevision(prompt) };
  }

  private insert(job: ImageJob, inputHash: string): void {
    this.db.run(`INSERT INTO jobs
      (id,request_id,input_hash,connection_id,connection_name,api_format,model,prompt,size,aspect_ratio,status,images_json,error,created_at,finished_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [job.id, job.request_id, inputHash, job.connection_id, job.connection_name,
      job.api_format, job.model, job.prompt, job.size, job.aspect_ratio, job.status, JSON.stringify(job.images), job.error, job.created_at, job.finished_at]);
    this.recordJobChange(job);
  }

  finish(id: string, status: Exclude<ImageJobStatus, "running">, images: GeneratedImage[], error: ImageJobFailure | "", finishedAt = new Date().toISOString()): void {
    const result = this.db.run(`UPDATE jobs SET status = ?, images_json = ?, error = ?, finished_at = ?
      WHERE id = ? AND status = 'running'`, [status, JSON.stringify(images), error, finishedAt, id]);
    const job = Number(result.changes) === 1 ? this.findJob(id) : null;
    if (job) this.recordJobChange(job);
  }

  private recordJobChange(job: ImageJob): void {
    writeImagesOverview(this.db, job);
    this.changedJobs?.push(job.id);
  }

  private jobFromRow(row: Row): ImageJob {
    return {
      id: String(row.id), project_id: this.partition, request_id: String(row.request_id),
      connection_id: String(row.connection_id), connection_name: String(row.connection_name),
      api_format: row.api_format as ImageJob["api_format"], model: String(row.model), prompt: String(row.prompt),
      ...(row.status === "saved" ? { revision: copyRevision(String(row.prompt)) } : {}),
      size: String(row.size), aspect_ratio: String(row.aspect_ratio), status: row.status as ImageJob["status"],
      images: JSON.parse(String(row.images_json)) as GeneratedImage[], error: imageJobFailure(row.error),
      created_at: String(row.created_at), finished_at: row.finished_at === null ? null : String(row.finished_at),
    };
  }
}
