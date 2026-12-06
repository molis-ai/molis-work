import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { readPages } from "./request.js";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FormQuestion, FormSubmissionRecord } from "../contract.js";
import { make } from "./dom.js";
import { collectAnswers, missingRequired, questionsDiffer } from "./fields.js";
import type { FormAnswer, FormPage } from "./page.js";
import { setBusy, setTab, showNote } from "./status.js";
import type { Translate } from "./types.js";

const uiText = globalThis.t;

export type Results = Page<FormSubmissionRecord> & { analysis: { submission_count: number } };
type Imported = { imported: number; skipped: number; rejected: Array<{ name: string; reason: string }> };

/** A submission's source as a person reads it; a source this page does not know is shown as it came. */
const sourceLabel = (_L: Translate, source: string) => source === "preview" ? uiText.text("form.try.label") : source === "fill" ? uiText.text("form.source.fill") : source === "file" ? uiText.text("form.source.file")
  : source === "agent" ? uiText.text("form.source.agent") : source === "mcp" ? uiText.text("form.source.mcp") : source === "workflow" ? uiText.text("form.source.workflow") : source === "plugin" ? uiText.text("form.source.plugin") : source;

/** One question's counts for choices and ratings (with the average), or its recent answers for text. */
const questionStat = (_L: Translate, question: FormQuestion, index: number, submissions: readonly FormSubmissionRecord[]) => {
  const card = make("article", "form-stat");
  const head = make("strong", "", (index + 1) + ". " + (question.title || uiText.text("form.result.untitled-question")));
  card.append(head);
  const values = submissions.map((submission) => String(submission.answers?.[question.id] ?? "")).filter(Boolean);
  const meta = make("small", "", uiText.text("form.result.answered", { count: values.length }));
  card.append(meta);
  if (["singleChoice", "multiChoice", "dropdown", "rating"].includes(question.type)) {
    const counts = new Map<string, number>();
    const labels = question.type === "rating" ? ["5", "4", "3", "2", "1"] : (question.options || []).map((option) => option.label);
    labels.forEach((label) => counts.set(label, 0));
    values.forEach((value) => (question.type === "multiChoice" ? value.split("\n") : [value]).forEach((item) => counts.set(item, (counts.get(item) || 0) + 1)));
    const bars = make("div", "form-stat-bars");
    counts.forEach((count, label) => {
      const row = document.createElement("div");
      const name = make("span", "", question.type === "rating" ? uiText.text("form.result.score", { score: label }) : label);
      const track = make("span", "form-stat-track");
      const fill = document.createElement("i"); fill.style.width = (values.length ? Math.round(count / values.length * 100) : 0) + "%"; track.append(fill);
      const value = make("span", "form-stat-count"); value.textContent = String(count);
      row.append(name, track, value); bars.append(row);
    });
    card.append(bars);
    if (question.type === "rating" && values.length) {
      const average = values.reduce((sum, value) => sum + Number(value), 0) / values.length;
      meta.textContent += " · " + uiText.text("form.result.average", { score: average.toFixed(1) });
    }
  } else if (values.length) {
    const texts = make("ul", "form-stat-texts");
    values.slice(-3).reverse().forEach((value) => { const item = make("li", "", value); texts.append(item); });
    card.append(texts);
  }
  return card;
};

/** Each question at a glance, under a line that says where the answers came from. */
const renderStats = (page: FormPage, questions: readonly FormQuestion[], submissions: readonly FormSubmissionRecord[]) => {
  const { readText, statsEl } = page;
  statsEl.replaceChildren();
  if (!submissions.length) return;
  const sources: Record<string, number> = {};
  submissions.forEach((submission) => { const key = submission.source || "preview"; sources[key] = (sources[key] || 0) + 1; });
  const origin = make("p", "form-stats-origin");
  origin.textContent = Object.entries(sources).map(([key, count]) => sourceLabel(readText, key) + " " + count).join(" · ");
  statsEl.append(origin);
  questions.forEach((question, index) => statsEl.append(questionStat(readText, question, index, submissions)));
};

const submissionCard = (_L: Translate, submission: FormSubmissionRecord, index: number) => {
  const card = make("article", "form-result");
  const head = document.createElement("strong");
  head.textContent = submission.submitted_at
    ? uiText.text("form.result.dated-response", { number: index + 1, date: dateArg(submission.submitted_at, "datetime-with-seconds") })
    : uiText.text("form.result.numbered-response", { number: index + 1 });
  card.append(head);
  const labels = new Map(submission.questions.map(question => [question.id, question.title]));
  Object.entries(submission.answers || {}).forEach(([questionId, answer]) => {
    const row = document.createElement("p");
    const label = make("span", "", labels.get(questionId) || questionId);
    const value = document.createElement("span");
    label.translate = false; value.translate = false;
    value.textContent = answer ? String(answer).replace(/\n/g, uiText.text("common.list.separator")) : "—";
    row.append(label, value);
    card.append(row);
  });
  return card;
};

export const loadResults = async (page: FormPage, signal?: AbortSignal) => {
  const { readText, sel, summaryEl, resultListEl } = page;
  if (!sel) return;
  const id = sel.id;
  const seq = ++page.resultsSeq;
  if (!signal) {
    summaryEl.textContent = uiText.text("form.result.loading");
    resultListEl.replaceChildren();
    page.statsEl.replaceChildren();
  }
  const payload = await readPages("/" + encodeURIComponent(id) + "/results", path => page.request<Results>("GET", path, undefined, signal), { signal });
  // Only the newest request for the form still open paints.
  if (signal?.aborted || seq !== page.resultsSeq || page.sel?.id !== id) return;
  const current = page.sel;
  const count = payload.analysis?.submission_count || 0;
  summaryEl.textContent = count ? uiText.text("form.result.count", { count }) : uiText.text("form.result.none");
  resultListEl.replaceChildren();
  payload.items.forEach((submission, index) => resultListEl.append(submissionCard(readText, submission, index)));
  renderStats(page, current.questions || [], payload.items);
};

/** The preview's 提交: a trial answer, sent once per distinct set of answers. */
export const submitPreview = async (page: FormPage) => {
  const { sel } = page;
  if (!sel || page.busy) return;
  setBusy(page, true);
  try {
    const answers = collectAnswers(page.previewEl);
    if (missingRequired(page.previewQuestions, answers)) { showNote(page, uiText.text("form.fill.missing-required"), true, "required"); return; }
    const input = { id: sel.id, answers };
    const fingerprint = JSON.stringify(input);
    if (!page.submitCall || page.submitCall.fingerprint !== fingerprint) page.submitCall = { fingerprint, request_id: crypto.randomUUID() };
    await page.request("POST", "/" + encodeURIComponent(sel.id) + "/submit", { answers, request_id: page.submitCall.request_id, source: "preview" });
    page.dirty = false;
    await loadResults(page);
    setTab(page, "results");
    showNote(page, uiText.text("form.result.submitted"), false);
  } catch (error) {
    // Answers are checked against the questions as they are now. When that refusal comes from questions changed elsewhere since the
    // preview was drawn, say so plainly; what was filled in stays on the page.
    const now = (error as { code?: unknown }).code === "form.invalid"
      ? await page.request<FormAnswer>("GET", "/" + encodeURIComponent(sel.id)).then(answer => answer.form.questions || [], () => null) : null;
    showNote(page, now && questionsDiffer(page.previewQuestions, now) ? uiText.text("form.preview.questions-changed") : (error as Error).message, true);
  } finally { setBusy(page, false); }
};

/** Answer files picked in 「导入答卷」: what was taken, skipped as already in, or refused, said in one note. */
export const importAnswers = async (page: FormPage, input: HTMLInputElement) => {
  const { sel } = page;
  const files = [...input.files || []];
  if (!files.length || !sel) return;
  setBusy(page, true);
  try {
    const contents = await Promise.all(files.map(async (file) => ({ name: file.name, content: await file.text() })));
    const result = await page.request<Imported>("POST", "/" + encodeURIComponent(sel.id) + "/answers", { files: contents });
    const parts = [uiText.text("form.import.done", { count: result.imported })];
    if (result.skipped) parts.push(uiText.text("form.import.skipped", { count: result.skipped }));
    if (result.rejected.length) {
      const items = result.rejected.map((item) => uiText.text("form.import.rejected-item", { name: item.name, reason: item.reason })).join(uiText.text("common.list.separator"));
      parts.push(uiText.text("form.import.rejected-detail", { count: result.rejected.length, items }));
    }
    showNote(page, parts.join(" · "), result.rejected.length > 0);
    await loadResults(page);
  } catch (error) {
    // The files are sent in one request, refused whole by the route's bound: say so and how to get them in, not the general wording.
    const tooLarge = (error as { code?: unknown }).code === "actions.input_too_large";
    showNote(page, tooLarge ? uiText.text("form.import.too-large") : (error as Error).message || uiText.text("form.import.failed"), true);
  } finally { setBusy(page, false); input.value = ""; }
};
