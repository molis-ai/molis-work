import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { answerColumn, DEFAULT_PAGE_SIZE, type ResultAnalysis } from "../pagination.js";
import { pagePath } from "./directory.js";
import { listArg, dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FormQuestion, FormSubmissionRecord } from "../contract.js";
import { make } from "./dom.js";
import { collectAnswers, missingRequired, questionsDiffer } from "./fields.js";
import type { FormAnswer, FormPage } from "./page.js";
import { setBusy, setTab, showFailure, showNote } from "./status.js";
import type { Translate } from "./types.js";

const uiText = globalThis.t;

export type Results = Page<FormSubmissionRecord> & { analysis: ResultAnalysis };
type Statistics = NonNullable<ResultAnalysis["statistics"]>;
type Imported = { imported: number; skipped: number; rejected: Array<{ name: string; reason: string }> };

/** A submission's source as a person reads it; a source this page does not know is shown as it came. */
const sourceLabel = (_L: Translate, source: string) => source === "preview" ? uiText.text("form.try.label") : source === "fill" ? uiText.text("form.source.fill") : source === "file" ? uiText.text("form.source.file")
  : source === "agent" ? uiText.text("form.source.agent") : source === "mcp" ? uiText.text("form.source.mcp") : source === "workflow" ? uiText.text("form.source.workflow") : source === "plugin" ? uiText.text("form.source.plugin") : source;

/** One question's counts for choices and ratings (with the average), or its recent answers for text. */
type ResultQuestion = Pick<FormQuestion, "id" | "title" | "type" | "options">;
const questionStat = (question: ResultQuestion, index: number, groups: Statistics["answers"], texts: string[]) => {
  const card = make("article", "form-stat");
  const head = make("strong", "", (index + 1) + ". " + (question.title || uiText.text("form.result.untitled-question")));
  card.append(head);
  const answered = groups.reduce((sum, group) => sum + group.count, 0);
  const meta = make("small", "", uiText.text("form.result.answered", { count: answered }));
  card.append(meta);
  if (["singleChoice", "multiChoice", "dropdown", "rating"].includes(question.type)) {
    const counts = new Map<string, number>();
    const labels = question.type === "rating" ? ["5", "4", "3", "2", "1"] : (question.options || []).map((option) => option.label);
    labels.forEach((label) => counts.set(label, 0));
    for (const { value, count } of groups) {
      for (const label of question.type === "multiChoice" ? value.split("\n") : [value]) counts.set(label, (counts.get(label) || 0) + count);
    }
    const bars = make("div", "form-stat-bars");
    counts.forEach((count, label) => {
      const row = document.createElement("div");
      const name = make("span", "", question.type === "rating" ? uiText.text("form.result.score", { score: label }) : label);
      const track = make("span", "form-stat-track");
      const fill = document.createElement("i"); fill.style.width = (answered ? Math.round(count / answered * 100) : 0) + "%"; track.append(fill);
      const value = make("span", "form-stat-count"); value.textContent = String(count);
      row.append(name, track, value); bars.append(row);
    });
    card.append(bars);
    if (question.type === "rating" && answered) {
      const average = groups.reduce((sum, { value, count }) => sum + Number(value) * count, 0) / answered;
      meta.textContent += " · " + uiText.text("form.result.average", { score: average.toFixed(1) });
    }
  } else if (answered) {
    const list = make("ul", "form-stat-texts");
    for (const text of texts) list.append(make("li", "", text));
    card.append(list);
  }
  return card;
};

/** Each question at a glance, under a line that says where the answers came from. */
const renderStats = (page: FormPage, questions: readonly FormQuestion[]) => {
  const { readText, statsEl } = page;
  statsEl.replaceChildren();
  const stats = page.statistics;
  if (!stats?.sources.length) return;
  const origin = make("p", "form-stats-origin");
  origin.textContent = stats.sources.map(({ source, count }) => sourceLabel(readText, source) + " " + count).join(" · ");
  statsEl.append(origin);
  const columns = new Map<string, { question: ResultQuestion; groups: Statistics["answers"]; texts: string[] }>();
  for (const question of questions) columns.set(answerColumn(question), { question, groups: [], texts: [] });
  for (const group of stats.answers) {
    const question = { id: group.question_id, type: group.type, title: group.title };
    const key = answerColumn(question);
    if (!columns.has(key)) columns.set(key, { question, groups: [], texts: [] });
    columns.get(key)!.groups.push(group);
  }
  for (const submission of page.submissions) for (const question of submission.questions) {
    const text = submission.answers[question.id];
    if (text && (question.type === "text" || question.type === "date")) columns.get(answerColumn(question))?.texts.push(text);
  }
  [...columns.values()].forEach(({ question, groups, texts }, index) => statsEl.append(questionStat(question, index, groups, texts)));
};

const submissionCard = (_L: Translate, submission: FormSubmissionRecord, index: number) => {
  const card = make("article", "form-result");
  const head = document.createElement("strong");
  head.textContent = submission.submitted_at
    ? uiText.text("form.result.dated-response", { number: index + 1, date: dateArg(submission.submitted_at, "datetime-with-seconds") })
    : uiText.text("form.result.numbered-response", { number: index + 1 });
  card.append(head);
  const questions = new Map(submission.questions.map(question => [question.id, question]));
  Object.entries(submission.answers || {}).forEach(([questionId, answer]) => {
    const row = document.createElement("p");
    const question = questions.get(questionId);
    const label = make("span", "", question?.title || questionId);
    const value = document.createElement("span");
    label.translate = false; value.translate = false;
    value.textContent = !answer ? "—" : question?.type === "multiChoice" ? globalThis.format.list.text(answer.split("\n")) : answer;
    row.append(label, value);
    card.append(row);
  });
  return card;
};

export const loadResults = (page: FormPage, more = false, signal = page.host.scope.signal): Promise<void> => {
  const id = page.sel?.id, seq = page.resultsSeq;
  const stale = () => seq !== page.resultsSeq || page.sel?.id !== id || signal.aborted;
  const read = page.resultRead.then(async () => {
    if (!id || stale() || (more && page.resultCursor === null)) return;
    if (!page.statistics) page.summaryEl.textContent = uiText.text("form.result.loading");
    const path = pagePath("/" + encodeURIComponent(id) + "/results", more ? DEFAULT_PAGE_SIZE : page.resultDepth, more ? page.resultCursor : null);
    const payload = await page.request<Results>("GET", path, undefined, signal);
    if (stale()) return;
    if (more) {
      const rows = new Map(page.submissions.map(row => [row.id, row]));
      for (const row of payload.items) rows.set(row.id, row);
      page.submissions = [...rows.values()];
      page.resultDepth += DEFAULT_PAGE_SIZE;
    } else {
      page.submissions = [...payload.items];
      page.statistics = payload.analysis.statistics;
    }
    page.resultCursor = payload.next_cursor;
    const top = page.workspace.scrollTop, count = payload.analysis.submission_count;
    page.summaryEl.textContent = count ? uiText.text("form.result.count", { count }) : uiText.text("form.result.none");
    const cards = document.createDocumentFragment();
    page.submissions.forEach((row, index) => cards.append(submissionCard(page.readText, row, index)));
    page.resultListEl.replaceChildren(cards);
    page.one<HTMLButtonElement>("[data-form-results-more]")!.hidden = page.resultCursor === null;
    renderStats(page, page.sel!.questions);
    page.workspace.scrollTop = top;
  });
  page.resultRead = read.catch(() => { /* Keep later refreshes and retries available. */ });
  return read;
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
    if (now && questionsDiffer(page.previewQuestions, now)) showNote(page, uiText.text("form.preview.questions-changed"), true);
    else showFailure(page, error, { fallback: uiText.text("form.fill.failed") });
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
      const items = listArg(result.rejected.map((item) => uiText.text("form.import.rejected-item", { name: item.name, reason: item.reason })));
      parts.push(uiText.text("form.import.rejected-detail", { count: result.rejected.length, items }));
    }
    showNote(page, parts.join(" · "), result.rejected.length > 0);
    await loadResults(page);
  } catch (error) {
    // The files are sent in one request, refused whole by the route's bound: say so and how to get them in, not the general wording.
    const tooLarge = (error as { code?: unknown }).code === "actions.input_too_large";
    if (tooLarge) showNote(page, uiText.text("form.import.too-large"), true);
    else showFailure(page, error, { fallback: uiText.text("form.import.failed") });
  } finally { setBusy(page, false); input.value = ""; }
};
