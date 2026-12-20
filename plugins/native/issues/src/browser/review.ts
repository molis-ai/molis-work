import { codeOf, isAbort, stepOf } from "./dom.js";
import { invalidNamingNote, issueNote } from "./note.js";
import type { IssuesPage, NamedResult, QuestionResult, ReviewJob } from "./types.js";

const t = globalThis.t;


/**
 * Saved records: Issue suggests a title and type for what is in the editor (`issues.suggest_name`, ISSUE-51) and fills
 * them in; nothing is written until the person saves, through the editor's versioned Save. A late answer, after the
 * person stopped, left, opened another record, or changed the words, is dropped (ISSUE-49).
 */
export function installReview(page: IssuesPage): void {
  const { state, scope, $ } = page;
  page.stopReview = async () => {
    const job = state.review;
    state.review = null;
    job?.controller.abort();
    $<HTMLButtonElement>("redo").disabled = false;
  };
  page.reviewIssue = async () => {
    if (state.review || state.importing) return;
    const data = page.values();
    if (!data.description.trim() && !data.images.length) { page.flag(t.text("issues.composer.need-words")); return; }
    const record = state.current;
    const controller = new AbortController();
    const job: ReviewJob = { target: record, data, controller };
    const reported = record && "context" in record ? record.context.page : null;
    state.review = job;
    $<HTMLButtonElement>("redo").disabled = true;
    page.flag(t.text("issues.review.working"));
    const active = () => state.review === job && state.current === job.target && state.editing && scope.alive;
    let result: NamedResult | QuestionResult;
    try {
      const signal = typeof AbortSignal.any === "function" ? AbortSignal.any([scope.signal, controller.signal]) : controller.signal;
      result = await page.api<NamedResult | QuestionResult>("suggest-name", { description: data.description, images: data.images, ...(reported ? { page: { url: reported.url, title: reported.title } } : {}) }, signal);
    } catch (error) {
      if (isAbort(error) || !active()) return;
      await page.stopReview();
      const code = codeOf(error);
      if (code === "issues.model_reply_invalid") page.flag(invalidNamingNote(error), false, error);
      else if (stepOf(error) === "open_model_settings") page.flag(issueNote("issues.review.model-down"), false, error);
      else page.flag(t.text("issues.review.failed"), false, error);
      return;
    }
    if (!active()) return;
    await page.stopReview();
    if (JSON.stringify(page.values()) !== JSON.stringify(data) || state.importing) { page.flag(t.text("issues.review.changed")); return; }
    if (result.status === "named") { page.fill({ ...data, title: result.title, type: result.type ?? data.type }); page.flag(t.text("issues.review.done")); }
    else page.flag(t.text("issues.review.need-more", { question: result.question }), false, undefined, true);
  };
}
