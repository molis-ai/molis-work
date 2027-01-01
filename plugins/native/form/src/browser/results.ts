import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { codeOf, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg, listArg, renderShareBar } from "@molis-ai/molis-work-plugin-sdk/ui";
import { answerColumn, DEFAULT_PAGE_SIZE, usesOptions, type ResultAnalysis } from "../pagination.js";
import type { FormQuestion, FormRecord, FormSubmissionRecord } from "../contract.js";
import { formPath, formTitle, make, markTrial, pagePath, setTab, showFailure, showNote, type FormAnswer, type FormPage } from "./status.js";

const uiText = globalThis.t;

export type Results = Page<FormSubmissionRecord> & { analysis: ResultAnalysis };
type Statistics = NonNullable<ResultAnalysis["statistics"]>;
type Imported = { imported: number; skipped: number; rejected: Array<{ name: string; reason: string }> };
type ResultQuestion = Pick<FormQuestion, "id" | "title" | "type" | "options">;
interface Tally { readonly label: string; readonly count: number }

// --- Answer fields (preview & fill page) ---

const radioOrCheckGroup = (question: FormQuestion, multi: boolean, items: readonly string[], extraClass = "") => {
  const box = make("div", extraClass ? `form-preview-options ${extraClass}` : "form-preview-options");
  box.dataset.answerId = question.id;
  box.dataset.answerKind = multi ? "multi" : "single";
  for (const text of items) {
    const label = make("label", "form-preview-option");
    const input = document.createElement("input");
    input.type = multi ? "checkbox" : "radio";
    input.className = multi ? "mw-check" : "mw-radio";
    input.name = "q-" + question.id;
    input.value = text;
    label.append(input, document.createTextNode(text));
    box.append(label);
  }
  return box;
};

const answerField = (question: FormQuestion) => {
  if (question.type === "singleChoice" || question.type === "multiChoice") {
    return radioOrCheckGroup(question, question.type === "multiChoice", (question.options || []).map(option => option.label));
  }
  if (question.type === "rating") return radioOrCheckGroup(question, false, ["1", "2", "3", "4", "5"], "form-preview-rating");
  if (question.type === "dropdown") {
    const input = make("select", "mw-select");
    input.dataset.answerId = question.id;
    input.append(new Option("", ""));
    (question.options || []).forEach(option => input.append(new Option(option.label, option.label)));
    return input;
  }
  if (question.type === "date") {
    const input = make("input", "mw-input");
    input.dataset.answerId = question.id;
    input.type = "date";
    // The platform dresses and clears every date field the same way (`molisEnhanceDateInputs`); typing a date stays the browser's own.
    input.dataset.mwDate = "";
    return input;
  }
  const input = make("textarea", "mw-input");
  input.dataset.answerId = question.id;
  input.rows = 2;
  return input;
};

const buildFields = (container: Element, questions: readonly FormQuestion[]) => {
  questions.forEach((question) => {
    const field = make("div", "form-field");
    const isGroup = question.type === "singleChoice" || question.type === "multiChoice" || question.type === "rating";
    const title = document.createElement(isGroup ? "span" : "label");
    title.id = "form-question-" + crypto.randomUUID();
    title.textContent = question.title;
    const required = question.required ? uiText.text("form.question.required") : uiText.text("form.question.optional");
    title.append(make("span", "form-requirement", question.type === "multiChoice"
      ? globalThis.format.list.text([uiText.text("form.question.several"), required]) : required));
    const role = question.type === "singleChoice" || question.type === "rating" ? "radiogroup" : "group";
    field.setAttribute("role", role);
    field.setAttribute("aria-labelledby", title.id);
    if (role === "radiogroup") field.setAttribute("aria-required", String(question.required));
    field.append(title, answerField(question));
    field.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input:not([type=radio]):not([type=checkbox]),select,textarea").forEach((input) => {
      input.id = title.id + "-input";
      if (title instanceof HTMLLabelElement) title.htmlFor = input.id;
      input.setAttribute("aria-labelledby", title.id);
      input.setAttribute("aria-required", String(question.required));
    });
    container.append(field);
  });
  window.molisEnhanceDateInputs?.(container);
};

/** Whether the questions an answer was filled against differ from the form's questions now, compared by what they ask (not a version). */
export const questionsDiffer = (shown: readonly FormQuestion[], now: readonly FormQuestion[]) => {
  const asked = (questions: readonly FormQuestion[]) =>
    JSON.stringify(questions.map(question => [question.id, question.type, question.title, question.required, (question.options ?? []).map(option => option.label)]));
  return asked(shown) !== asked(now);
};

export const collectAnswers = (container: Element) => {
  const answers: Record<string, string> = Object.create(null);
  container.querySelectorAll<HTMLElement>("[data-answer-id]").forEach((node) => {
    const id = node.dataset.answerId!;
    if (node.dataset.answerKind === "multi") {
      answers[id] = [...node.querySelectorAll<HTMLInputElement>("input:checked")].map((input) => input.value).join("\n");
      return;
    }
    if (node.dataset.answerKind === "single") {
      answers[id] = node.querySelector<HTMLInputElement>("input:checked")?.value || "";
      return;
    }
    answers[id] = (node as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
  });
  return answers;
};

/** The first required question left empty, if any. */
export const missingRequired = (questions: readonly FormQuestion[], answers: Record<string, string>) =>
  questions.find((question) => question.required && !String(answers[question.id] || "").trim());

export const answerProgress = (node: HTMLElement, answers: Record<string, string>) => {
  const values = Object.values(answers);
  const text = uiText.text("form.fill.progress", { done: values.filter(value => value.trim()).length, total: values.length });
  if (node.textContent !== text) node.textContent = text;
};

export const focusAnswer = (fields: HTMLElement, question: FormQuestion) => {
  const field = [...fields.querySelectorAll<HTMLElement>("[data-answer-id]")].find(node => node.dataset.answerId === question.id);
  if (!field) return;
  field.scrollIntoView({ block: "nearest" });
  (field.querySelector<HTMLElement>("input") ?? field).focus();
};

// Compare as the store does. Keep the original answers for display and submission.
const answerKey = (answers: Record<string, string>) =>
  JSON.stringify(answers, (_, value: unknown) => typeof value === "string" ? value.trim() : value);

/** Per respondent, keep the request ID until acknowledged. Null means already accepted. */
export const answerSheet = (page: FormPage, record: FormRecord, fields: HTMLElement, source: "preview" | "fill") => {
  const questions = record.questions || [];
  buildFields(fields, questions);
  const receipts = new Map<string, string | null>();
  return {
    questions,
    get pending() { return [...receipts.values()].some(id => id !== null); },
    async submit(answers: Record<string, string>) {
      const key = answerKey(answers);
      const request_id = receipts.get(key);
      if (request_id !== null) {
        const id = request_id ?? crypto.randomUUID();
        receipts.set(key, id);
        await page.request("POST", formPath(record.id, "/submit"), { answers, request_id: id, source }, page.host.scope.signal);
        receipts.set(key, null);
      }
      return answerKey(collectAnswers(fields)) !== key;
    },
  };
};

export const renderPreview = (page: FormPage, record: FormRecord) => {
  page.previewEl.replaceChildren();
  page.one("[data-form-preview-title]")!.textContent = formTitle(record);
  page.one("[data-form-preview-description]")!.textContent = record.description;
  const empty = !record.questions.length;
  const submitBtn = page.previewForm.querySelector<HTMLElement>("[data-form-submit]");
  if (submitBtn) submitBtn.hidden = empty;
  if (empty) page.previewEl.append(make("p", "form-preview-empty", uiText.text("form.preview.empty")));
  else page.trial = answerSheet(page, record, page.previewEl, "preview");
  answerProgress(page.one("[data-form-progress]")!, collectAnswers(page.previewEl));
};

// --- Results & imports ---

/** A submission's source as a person reads it; a source this page does not know is shown as it came. */
const sourceLabel = (source: string) => source === "preview" ? uiText.text("form.try.label") : source === "fill" ? uiText.text("form.source.fill") : source === "file" ? uiText.text("form.source.file")
  : source === "agent" ? uiText.text("form.source.agent") : source === "mcp" ? uiText.text("form.source.mcp") : source === "workflow" ? uiText.text("form.source.workflow") : source === "plugin" ? uiText.text("form.source.plugin") : source;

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
  const caption = question.title || uiText.text("form.result.untitled-question");
  card.dataset.number = String(index + 1).padStart(2, "0");
  const answered = groups.reduce((sum, group) => sum + group.count, 0);
  const total = uiText.text("form.result.answered", { count: answered });
  if (!answered || !(usesOptions(question.type) || question.type === "rating")) {
    card.append(make("strong", "", caption), make("p", "mw-share__total", total));
    if (answered) {
      const list = make("ul", "form-stat-texts");
      for (const text of texts) list.append(make("li", "", text));
      card.append(list);
      if (texts.length > 2) {
        const toggle = make("button", "mw-btn mw-btn--link mw-btn--sm", uiText.text("form.result.expand"));
        toggle.type = "button";
        toggle.setAttribute("aria-expanded", "false");
        toggle.onclick = () => {
          const open = list.classList.toggle("is-expanded");
          toggle.setAttribute("aria-expanded", String(open));
          toggle.textContent = open ? uiText.text("form.result.collapse") : uiText.text("form.result.expand");
        };
        card.append(toggle);
      }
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
  const { statsEl } = page;
  statsEl.replaceChildren();
  const stats = page.statistics;
  const origin = page.one("[data-form-sources]")!;
  origin.textContent = "";
  if (!stats?.sources.length) return;
  const sources = stats.sources.map(({ source, count }) => uiText.text("form.result.source-count", { source: sourceLabel(source), count }));
  origin.textContent = globalThis.format.list.text(sources);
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

const submissionCard = (submission: FormSubmissionRecord) => {
  const card = make("article", "form-result");
  for (const question of submission.questions) {
    const answer = submission.answers[question.id];
    const row = document.createElement("p");
    const label = make("span", "", question.title || uiText.text("form.result.untitled-question"));
    const value = document.createElement("span");
    label.translate = false;
    value.translate = false;
    value.textContent = !answer ? "—" : question.type === "multiChoice" ? globalThis.format.list.text(answer.split("\n")) : answer;
    row.append(label, value);
    card.append(row);
  }
  return card;
};

/** Browse the snapshot the respondent saw. Only one answer sheet is mounted, even after several pages. */
export const showReport = (page: FormPage, individual: boolean) => {
  const row = page.submissions[page.resultIndex];
  const each = individual && !!row;
  page.statsEl.hidden = each;
  page.one("[data-form-individual]")!.hidden = !each;
  page.one("[data-form-results-more]")!.hidden = each || page.resultCursor === null;
  page.bench.querySelectorAll<HTMLElement>("[data-form-report]").forEach(button => {
    const active = button.dataset.formReport === (each ? "each" : "stats");
    button.classList.toggle("is-current", active);
    button.setAttribute("aria-pressed", String(active));
  });
  page.resultListEl.replaceChildren();
  if (!row || !each) return;
  page.one<HTMLButtonElement>("[data-form-previous]")!.disabled = page.resultIndex === 0;
  page.one<HTMLButtonElement>("[data-form-next]")!.disabled = page.resultIndex + 1 >= page.submissions.length && page.resultCursor === null;
  page.one("[data-form-position]")!.textContent = uiText.text("form.result.position", { index: page.resultIndex + 1, total: page.resultTotal });
  const source = sourceLabel(row.source);
  page.one("[data-form-submitted]")!.textContent = row.submitted_at
    ? uiText.text("form.result.dated-response", { source, date: dateArg(row.submitted_at, "datetime-with-seconds") }) : source;
  page.resultListEl.append(submissionCard(row));
};

/** The pager owns its disabled state at either end. Only fetching another page needs a wait on the arrow. */
export const moveResponse = async (page: FormPage, step: number) => {
  const seq = page.resultsSeq, index = page.resultIndex;
  if (step > 0 && index + 1 === page.submissions.length && page.resultCursor !== null) {
    await page.work.press(page.one<HTMLButtonElement>("[data-form-next]"), () => page.work.track(() => loadResults(page, true)));
  }
  if (page.resultsSeq !== seq || page.resultIndex !== index || !page.statsEl.hidden || !page.submissions[index + step]) return;
  page.resultIndex += step;
  showReport(page, true);
};

export const loadResults = (page: FormPage, more = false, signal = page.host.scope.signal): Promise<void> => {
  const id = page.sel?.id, seq = page.resultsSeq;
  const stale = () => seq !== page.resultsSeq || page.sel?.id !== id || signal.aborted;
  // Keep the receipt for a completed submit/import on the editor line. Only the read needs to be retried.
  const errorLine = page.one("[data-form-results-error]")!, retry = page.one("[data-form-results-retry]")!;
  const failed = (error: unknown, message: string) => {
    if (stale() || isAbort(error)) return;
    errorLine.hidden = retry.hidden = false;
    molisWorkRequest.show(errorLine, error, message);
  };
  const read = page.resultRead.then(async () => {
    if (!id || stale() || (more && page.resultCursor === null)) return;
    if (!page.statistics) page.summaryEl.textContent = uiText.text("form.result.loading");
    let payload: Results;
    try {
      payload = await page.request<Results>("GET", pagePath(formPath(id, "/results"), more ? DEFAULT_PAGE_SIZE : page.resultDepth, more ? page.resultCursor : null), undefined, signal);
    } catch (error) {
      if (!stale()) {
        page.summaryEl.textContent = uiText.text("form.result.read-failed");
        failed(error, uiText.text("form.error.request"));
      }
      return;
    }
    if (stale()) return;
    errorLine.hidden = retry.hidden = true;
    const selected = page.statsEl.hidden ? page.submissions[page.resultIndex]?.id : undefined;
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
    page.resultIndex = selected ? Math.max(0, page.submissions.findIndex(row => row.id === selected)) : 0;
    const count = page.resultTotal = payload.analysis.submission_count;
    const pane = page.one("[data-form-pane=results]")!, top = pane.scrollTop;
    if (count > 0) page.bench.removeAttribute("data-stage-new");
    page.summaryEl.textContent = count ? uiText.text("form.result.count", { count }) : uiText.text("form.result.none");
    page.one("[data-form-result-empty]")!.hidden = count > 0;
    page.one("[data-form-result-each]")!.hidden = count === 0;
    page.bench.querySelectorAll<HTMLElement>("[data-form-export-csv]").forEach(button => { button.hidden = count === 0; });
    if (!more) void page.tables?.load(count, signal).catch(error => failed(error, uiText.text("form.table.read-failed")));
    renderStats(page, page.sel!.questions);
    showReport(page, !!selected);
    pane.scrollTop = top;
  });
  page.resultRead = read.catch(() => { /* Keep later refreshes and retries available. */ });
  return read;
};

/** Capture the answers at the press. An earlier queued action can change the page before the POST runs. */
export const submitPreview = (page: FormPage) => {
  const { trial, sel } = page;
  if (!trial || !sel) return;
  const answers = collectAnswers(page.previewEl);
  const missing = missingRequired(trial.questions, answers);
  if (missing) {
    focusAnswer(page.previewEl, missing);
    return showNote(page, uiText.text("form.fill.missing-required-title", { title: missing.title }), true, "required");
  }
  // Even an optional blank answer is a choice that a pending refresh must keep.
  markTrial(page);
  const current = () => page.trial === trial && !page.host.scope.signal.aborted;
  return page.work.press(page.previewForm.querySelector<HTMLButtonElement>("[data-form-submit]"), () => page.work.inTurn(async () => {
    if (!current()) return;
    let edited: boolean;
    try {
      edited = await trial.submit(answers);
    } catch (error) {
      if (!current()) return;
      const now = codeOf(error) === "form.invalid"
        ? await page.request<FormAnswer>("GET", formPath(sel.id)).then(answer => answer.form.questions || [], () => null) : null;
      if (!current()) return;
      if (now && questionsDiffer(trial.questions, now)) showNote(page, uiText.text("form.preview.questions-changed"), true);
      else showFailure(page, error, { fallback: uiText.text("form.fill.failed") });
      return;
    }
    if (!current()) return;
    page.bench.removeAttribute("data-stage-new");
    if (edited) return showNote(page, uiText.text("form.fill.edits-unsubmitted"), false);
    setTab(page, "results");
    showNote(page, uiText.text("form.result.submitted"), false);
    await loadResults(page);
  }));
};

/** Answer files picked in 「导入答卷」: what was taken, skipped as already in, or refused, said in one note. */
export const importAnswers = (page: FormPage) => {
  const id = page.sel?.id, editor = page.editorSeq;
  const input = page.one<HTMLInputElement>("[data-form-import-files]");
  if (!id || !input) return;
  const current = () => !page.host.scope.signal.aborted && page.editorSeq === editor && page.sel?.id === id;
  const take = async (files: File[]) => {
    if (!current()) return;
    try {
      const read = await Promise.allSettled(files.map(file => file.text()));
      if (!current()) return;
      const contents = read.flatMap((item, i) => item.status === "fulfilled" ? [{ name: files[i]!.name, content: item.value }] : []);
      const result: Imported = contents.length ? await page.request<Imported>("POST", formPath(id, "/answers"), { files: contents }) : { imported: 0, skipped: 0, rejected: [] };
      if (!current()) return;
      if (result.imported > 0) page.bench.removeAttribute("data-stage-new");
      read.forEach((item, i) => {
        if (item.status === "rejected") result.rejected.push({ name: files[i]!.name, reason: uiText.text("form.error.file-unreadable") });
      });
      const parts = [uiText.text("form.import.done", { count: result.imported })];
      if (result.skipped) parts.push(uiText.text("form.import.skipped", { count: result.skipped }));
      if (result.rejected.length) {
        const items = listArg(result.rejected.map((item) => uiText.text("form.import.rejected-item", { name: item.name, reason: item.reason })));
        parts.push(uiText.text("form.import.rejected-detail", { count: result.rejected.length, items }));
      }
      showNote(page, parts.join(" · "), result.rejected.length > 0);
      if (!contents.length) return;
    } catch (error) {
      if (!current()) return;
      // The files are sent in one request, refused whole by the route's bound: say so and how to get them in, not the general wording.
      const tooLarge = codeOf(error) === "actions.input_too_large";
      if (tooLarge) showNote(page, uiText.text("form.import.too-large"), true);
      else showFailure(page, error, { fallback: uiText.text("form.import.failed") });
      return;
    }
    await loadResults(page);
  };
  // Bind the picker to the editor that opened it, and snapshot the files before waiting for other page work.
  input.onchange = () => {
    input.onchange = null;
    const files = [...input.files || []];
    input.value = "";
    if (files.length && current()) void page.work.press(page.one<HTMLButtonElement>("[data-form-import]"), () => page.work.inTurn(() => take(files)));
  };
  input.click();
};
