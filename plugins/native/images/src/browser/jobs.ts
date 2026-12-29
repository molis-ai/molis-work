import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { collectPages, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { IMAGES_PAGE_SIZE } from "../constants.js";
import { syncModel } from "./models.js";
import { listFailure, paintList, paintResult, showCompose } from "./history.js";
import type { ImageJob, ImagesPage } from "./page.js";

const uiText = globalThis.t;

/** A change of project starts the page over: the other project's jobs, selection and unsent submission do not carry across. */
export function ensureContext(page: ImagesPage): void {
  const { s, el } = page;
  if (s.context === page.projectId()) return;
  s.context = page.projectId();
  s.listSeq += 1;
  s.loadSeq += 1;
  s.draftVersion++;
  s.models = [];
  s.modelsRead = "";
  s.ownSize = false;
  el.model.replaceChildren();
  s.copyDraft?.form.stop();
  s.copyDraft = undefined;
  s.jobs = [];
  s.olderPage = undefined;
  s.selectedJob = null;
  s.jobId = "";
  s.openerJobId = undefined;
  s.pending = null;
  s.submitting = null;
  s.cancelling = false;
  s.resultSignature = "";
  page.restoreDraft();
  page.publishContext(null);
  listFailure(page);
  paintList(page);
  syncModel(page);
  page.field("title").textContent = uiText.text("images.compose.new");
  el.result.replaceChildren();
  el.result.hidden = true;
  el.compose.hidden = false;
  page.say("");
}

export function rememberJob(page: ImagesPage, job: ImageJob): void {
  const { s } = page;
  s.listSeq += 1;
  // A background result can reach this page before the receipt that accepted its generation.
  const known = s.jobs.find(item => item.id === job.id) ?? (s.selectedJob?.id === job.id ? s.selectedJob : null);
  if (job.status === "running" && known && known.status !== "running") job = known;
  updateJob(page, job.id, job);
  paintList(page);
}

export async function readJob(page: ImagesPage, id: string, signal: AbortSignal): Promise<ImageJob | null> {
  try {
    return (await page.request<{ job: ImageJob }>("GET", `/jobs/${encodeURIComponent(id)}`, undefined, signal)).job;
  } catch (error) {
    if (statusOf(error) === 404) return null;
    throw error;
  }
}

/** A lost acceptance gives the page the request ID, not the job ID. Read under the current grant without growing the visible list. */
export async function readSubmission(page: ImagesPage, requestId: string, current: () => boolean): Promise<ImageJob | null> {
  const { signal } = page.life;
  const [match] = await collectPages<ImageJob>(async cursor => {
    if (!current()) throw new DOMException("The project changed", "AbortError");
    const path = cursor ? `/jobs?${new URLSearchParams({ cursor })}` : "/jobs";
    const result = await page.request<Page<ImageJob>>("GET", path, undefined, signal);
    const items = result.items.filter(job => job.request_id === requestId);
    return { items, next_cursor: items.length ? null : result.next_cursor };
  }, { signal });
  return match ?? null;
}

/** Keep the already opened prefix when rereading. Older records are read only on request or by their selected ID. */
async function readHistory(page: ImagesPage, signal: AbortSignal, current: () => boolean, older: boolean): Promise<void> {
  const { s } = page;
  if (older && !s.olderPage) return;
  const query = new URLSearchParams();
  if (older && s.olderPage) query.set("cursor", s.olderPage.cursor);
  if (!older && s.jobs.length > IMAGES_PAGE_SIZE) query.set("page_size", String(s.jobs.length));
  const path = query.size ? `/jobs?${query}` : "/jobs";
  const result: Page<ImageJob> = await page.request("GET", path, undefined, signal);
  if (!current()) return;
  const jobs = older ? [...s.jobs, ...result.items] : [...result.items];
  const id = s.jobId;
  const selected = id ? jobs.find(job => job.id === id) ?? (older && s.selectedJob?.id === id ? s.selectedJob : null) ?? await readJob(page, id, signal) : null;
  if (!current()) return;
  s.jobs = jobs;
  const last = jobs.at(-1);
  s.olderPage = result.next_cursor !== null && last ? { cursor: result.next_cursor, after: { created_at: last.created_at, id: last.id } } : null;
  paintList(page);
  if (id && s.jobId === id) {
    if (selected) paintResult(page, selected); else showCompose(page);
  }
}

async function readChangedJobs(page: ImagesPage, signal: AbortSignal, current: () => boolean, ids: readonly string[]): Promise<void> {
  const { s } = page;
  if (s.olderPage === undefined) {
    await readHistory(page, signal, current, false);
    return;
  }
  for (const id of new Set(ids)) {
    const job = await readJob(page, id, signal);
    if (!current()) return;
    updateJob(page, id, job);
  }
  paintList(page);
}

/** A changed or selected older record can be opened without moving the history's page boundary. */
function updateJob(page: ImagesPage, id: string, job: ImageJob | null): void {
  const { s } = page;
  const index = s.jobs.findIndex(item => item.id === id);
  if (index >= 0) s.jobs.splice(index, 1);
  const boundary = s.olderPage?.after;
  if (job && (!boundary || newestFirst(job, boundary) <= 0)) {
    const before = s.jobs.findIndex(other => newestFirst(job, other) < 0);
    s.jobs.splice(before === -1 ? s.jobs.length : before, 0, job);
  }
  if (s.jobId === id) {
    if (job) paintResult(page, job); else showCompose(page);
  }
}

/** Same descending timestamp and UUID order as the history query. */
function newestFirst(left: Pick<ImageJob, "created_at" | "id">, right: Pick<ImageJob, "created_at" | "id">): number {
  if (left.created_at !== right.created_at) return left.created_at > right.created_at ? -1 : 1;
  return left.id === right.id ? 0 : left.id > right.id ? -1 : 1;
}

/** Page turns and refreshes share a queue so a notification cannot discard an in-flight page turn. */
export function loadJobs(page: ImagesPage, signal = page.life.signal, options: { older?: boolean; ids?: readonly string[] } = {}): Promise<void> {
  const { s, life } = page;
  const context = page.projectId();
  const read = s.historyRead.then(async () => {
    if (signal.aborted || !life.alive || context !== page.projectId()) return;
    ensureContext(page);
    const live = () => !signal.aborted && life.alive && page.root.isConnected && context === page.projectId();
    while (live()) {
      const seq = s.listSeq;
      const current = () => live() && seq === s.listSeq;
      try {
        if (options.ids) await readChangedJobs(page, signal, current, options.ids);
        else await readHistory(page, signal, current, options.older === true);
      } catch (error) {
        if (!current()) continue;
        const retry = () => { if (current()) void loadJobs(page, signal, options).catch(() => undefined); };
        listFailure(page, { error, fallback: uiText.text("images.error.history"), retry });
        if (s.jobId) page.showFailure(error, uiText.text("images.error.progress"), undefined, { retry });
        throw error;
      }
      if (current()) {
        listFailure(page);
        return;
      }
    }
  });
  s.historyRead = read.catch(() => undefined);
  return read;
}
