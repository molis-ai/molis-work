import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { answerColumn, DEFAULT_PAGE_SIZE, type ResultAnalysis } from "../pagination.js";
import { pagePath } from "./directory.js";
import { dateArg, listArg, renderShareBar } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FormQuestion, FormSubmissionRecord } from "../contract.js";
import { make } from "./dom.js";
import { collectAnswers, missingRequired, questionsDiffer } from "./fields.js";
import type { FormAnswer, FormPage } from "./page.js";
import { setTab, showFailure, showNote } from "./status.js";
import { inTurn, pressing } from "./turns.js";
import type { Translate } from "./types.js";

const uiText = globalThis.t;

export type Results = Page<FormSubmissionRecord> & { analysis: ResultAnalysis };
type Statistics = NonNullable<ResultAnalysis["statistics"]>;
type Imported = { imported: number; skipped: number; rejected: Array<{ name: string; reason: string }> };

/** A submission's source as a person reads it; a source this page does not know is shown as it came. */
const sourceLabel = (_L: Translate, source: string) => source === "preview" ? uiText.text("form.try.label") : source === "fill" ? uiText.text("form.source.fill") : source === "file" ? uiText.text("form.source.file")
  : source === "agent" ? uiText.text("form.source.agent") : source === "mcp" ? uiText.text("form.source.mcp") : source === "workflow" ? uiText.text("form.source.workflow") : source === "plugin" ? uiText.text("form.source.plugin") : source;

type ResultQuestion = Pick<FormQuestion, "id" | "title" | "type" | "options">;
interface Tally { readonly label: string; readonly count: number }

const people = (count: number) => uiText.text("form.result.people", { count });
const shareText = (share: number) => globalThis.format.number(share, "percent");

/** How many chose each option, in the form's order; an option since renamed or removed keeps the answers it was given, after the others. */
const tallies = (question: ResultQuestion, groups: Statistics["answers"]): Tally[] => {
  const counts = new Map<string, number>();
  const labels = question.type === "rating" ? ["5", "4", "3", "2", "1"] : (question.options || []).map((option) => option.label);
  labels.forEach((label) => counts.set(label, 0));
  for (const { value, count } of groups) {
    for (const label of question.type === "multiChoice" ? value.split("\n") : [value]) counts.set(label, (counts.get(label) || 0) + count);
  }
  return [...counts].map(([label, count]) => ({ label: question.type === "rating" ? uiText.text("form.result.score", { score: label }) : label, count }));
};

/** One bar to an option, each on the same scale of everyone who answered: several can apply to one person, so they do not add up to a whole. */
const optionBars = (caption: string, total: string, rows: readonly Tally[], answered: number) => {
  const figure = make("figure", "mw-chart form-bars");
  const list = make("ul", "form-bars__rows");
  for (const { label, count } of rows) {
    const row = document.createElement("li"), track = make("span", "form-bars__track"), fill = document.createElement("i");
    fill.style.inlineSize = (count / answered) * 100 + "%";
    track.append(fill);
    row.append(make("span", "form-bars__name", label), track, make("span", "mw-num", people(count)), make("strong", "mw-num", shareText(count / answered)));
    list.append(row);
  }
  figure.append(make("figcaption", "", caption), make("p", "mw-share__total", total), list);
  return figure;
};

/** One question's answers: how many chose each option and what share that is, the average of a rating, or the latest words for a text. */
const questionStat = (question: ResultQuestion, index: number, groups: Statistics["answers"], texts: string[]) => {
  const card = make("article", "form-stat");
  const caption = (index + 1) + ". " + (question.title || uiText.text("form.result.untitled-question"));
  const answered = groups.reduce((sum, group) => sum + group.count, 0);
  const total = uiText.text("form.result.answered", { count: answered });
  const choices = ["singleChoice", "multiChoice", "dropdown", "rating"].includes(question.type);
  if (!answered || !choices) {
    card.append(make("strong", "", caption), make("p", "mw-share__total", total));
    if (answered) {
      const list = make("ul", "form-stat-texts");
      for (const text of texts) list.append(make("li", "", text));
      card.append(list);
    }
    return card;
  }
  const rows = tallies(question, groups);
  // One answer a person and few enough options to tell apart: parts of one whole. Otherwise each option is measured on its own.
  if ((question.type === "singleChoice" || question.type === "dropdown") && rows.length <= 5) {
    const template = document.createElement("template");
    template.innerHTML = renderShareBar({ caption, total,
      parts: rows.map(({ label, count }) => ({ name: label, value: people(count), share: count / answered, shareLabel: shareText(count / answered) })) });
    card.append(template.content);
    return card;
  }
  const average = groups.reduce((sum, { value, count }) => sum + Number(value) * count, 0) / answered;
  card.append(optionBars(caption, question.type === "multiChoice" ? uiText.text("form.result.answered-multi", { count: answered })
    : question.type === "rating" ? total + " · " + uiText.text("form.result.average", { score: average.toFixed(1) }) : total, rows, answered));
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
    page.one("[data-form-result-empty]")!.hidden = count > 0;
    page.one("[data-form-result-each]")!.hidden = count === 0;
    page.bench.querySelectorAll<HTMLElement>("[data-form-export-csv], [data-form-to-dataset]").forEach(button => { button.hidden = count === 0; });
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
export const submitPreview = (page: FormPage) => pressing(page.previewForm.querySelector<HTMLButtonElement>("[data-form-submit]"), () => inTurn(page, async () => {
  const { sel } = page;
  if (!sel) return;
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
  }
}));

/** Answer files picked in 「导入答卷」: what was taken, skipped as already in, or refused, said in one note. */
export const importAnswers = (page: FormPage, input: HTMLInputElement) => pressing(page.one<HTMLButtonElement>("[data-form-import]"), () => inTurn(page, async () => {
  const { sel } = page;
  const files = [...input.files || []];
  if (!files.length || !sel) return;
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
  } finally { input.value = ""; }
}));
