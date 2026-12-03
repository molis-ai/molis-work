import type { FormOption, FormQuestion, FormQuestionInput } from "../contract.js";
import { icon, make } from "./dom.js";
import type { FormPage } from "./page.js";

const uiText = globalThis.t;

/** The editor's question rows: read back from the page, and drawn from a form's questions. */
export const usesOptions = (type: string | undefined) => type === "singleChoice" || type === "multiChoice" || type === "dropdown";

export const questionsFromDom = (page: FormPage) => [...page.questionsEl.querySelectorAll<HTMLElement>("[data-form-question]")].map((row, index) => {
  const type = row.querySelector<HTMLSelectElement>("[data-question-type]")!.value;
  const options = usesOptions(type)
    ? [...row.querySelectorAll<HTMLInputElement>("[data-option-label]")].map((input, optionIndex) => ({
      id: input.dataset.optionId || "",
      label: input.value.trim() || uiText.text("form.option.word") + " " + (optionIndex + 1),
    }))
    : undefined;
  return {
    id: row.dataset.questionId,
    type,
    title: row.querySelector<HTMLInputElement>("[data-question-title]")!.value,
    required: row.querySelector<HTMLInputElement>("[data-question-required]")!.checked,
    order: index + 1,
    options,
    ...(row.dataset.copyOf ? { copy_of: row.dataset.copyOf } : {}),
  };
});

type Draft = ReturnType<typeof questionsFromDom>[number];
type Comparable = { readonly type?: string; readonly title?: string; readonly required?: boolean; readonly copy_of?: string; readonly options?: readonly Partial<FormOption>[] };
const content = (question: Comparable) => JSON.stringify([question.type, question.title, Boolean(question.required), question.copy_of ?? null,
  (question.options ?? []).map(option => [option.id, option.label])]);

/** The questions on the page that differ from the ones the page last read: the person's edits since then (new ones included). */
export const editedQuestions = (read: readonly FormQuestion[], drafts: readonly Draft[]) => {
  const before = new Map(read.map(question => [question.id, content(question)]));
  return drafts.filter(draft => before.get(draft.id ?? "") !== content(draft)).map(draft => draft.id ?? "");
};

/**
 * Brings what a save kept into the editor without touching what the person typed since sending it: questions added elsewhere and the
 * copies a save kept appear in place, one another writer changed is redrawn while its row still holds what was sent, and one removed
 * elsewhere goes while untouched. `readVersion` is the version the save was sent against, `saved` the form the Host returned.
 */
export const applySavedQuestions = (page: FormPage, sent: readonly Draft[], readVersion: number, saved: { readonly version: number; readonly questions: readonly FormQuestion[] }) => {
  const rows = new Map([...page.questionsEl.querySelectorAll<HTMLElement>("[data-form-question]")].map(row => [row.dataset.questionId ?? "", row]));
  const asSent = new Map(sent.map(draft => [draft.id ?? "", content(draft)]));
  const onPage = new Map(questionsFromDom(page).map(draft => [draft.id ?? "", content(draft)]));
  const untouched = (id: string) => asSent.has(id) && onPage.get(id) === asSent.get(id);
  const kept = new Set(saved.questions.map(question => question.id));
  for (const [id, row] of rows) if (!kept.has(id) && untouched(id)) row.remove();
  let previous: HTMLElement | null = null;
  for (const question of saved.questions) {
    const row = rows.get(question.id);
    const theirs = (question.changed_at_version ?? 0) > readVersion && (question.changed_at_version ?? 0) < saved.version;
    if (row) {
      if (theirs && untouched(question.id)) {
        const fresh = renderQuestion(page, question);
        row.replaceWith(fresh);
        previous = fresh;
      }
      else previous = row;
    } else if (!asSent.has(question.id)) {
      const fresh = renderQuestion(page, question);
      if (previous) previous.after(fresh); else page.questionsEl.prepend(fresh);
      previous = fresh;
    }
  }
};

/** The person edited a copy a save kept: it is their question now, no longer marked. */
export const clearCopyMark = (row: HTMLElement | null) => {
  if (!row?.dataset.copyOf) return;
  delete row.dataset.copyOf;
  row.querySelector("[data-question-copy]")?.remove();
};

export const addOptionRow = (_page: FormPage, container: Element, option?: Partial<FormOption>) => {
  const row = make("div", "form-option-row");
  const input = make("input", "mw-input");
  input.dataset.optionLabel = "true";
  input.dataset.optionId = option?.id || crypto.randomUUID();
  input.value = option?.label || "";
  input.placeholder = uiText.text("form.option.word");
  const remove = make("button", "mw-btn mw-btn--ghost mw-btn--icon-only");
  remove.type = "button";
  remove.dataset.optionRemove = "true";
  remove.setAttribute("aria-label", uiText.text("form.option.remove"));
  remove.innerHTML = icon("icon-x");
  row.append(input, remove);
  container.append(row);
};

export const fillOptions = (page: FormPage, row: Element, type: string | undefined, options: readonly Partial<FormOption>[] | undefined) => {
  const optionsEl = row.querySelector("[data-question-options]")!;
  optionsEl.replaceChildren();
  if (!usesOptions(type)) return;
  const box = make("div", "form-option-list");
  const source = options && options.length ? options : [{ label: "" }, { label: "" }];
  source.forEach((option) => addOptionRow(page, box, option));
  const add = make("button", "mw-btn mw-btn--ghost", uiText.text("form.option.add"));
  add.type = "button";
  add.dataset.optionAdd = "true";
  optionsEl.append(box, add);
};

export const renderQuestion = (page: FormPage, question: FormQuestionInput) => {
  const row = make("div", "form-question");
  row.dataset.formQuestion = "true";
  row.dataset.questionId = question.id;
  row.innerHTML = '<input class="mw-input" data-question-title autocomplete="off">'
    + '<select class="mw-select" data-question-type>'
    + '<option value="text">' + uiText.text("form.type.text") + '</option>'
    + '<option value="singleChoice">' + uiText.text("form.type.single") + '</option>'
    + '<option value="multiChoice">' + uiText.text("form.type.multi") + '</option>'
    + '<option value="dropdown">' + uiText.text("form.type.dropdown") + '</option>'
    + '<option value="rating">' + uiText.text("form.type.rating") + '</option>'
    + '<option value="date">' + uiText.text("form.type.date") + '</option>'
    + '</select>'
    + '<label class="mw-check-row"><input class="mw-check" type="checkbox" data-question-required><span>' + uiText.text("form.question.required") + '</span></label>'
    + '<span class="form-question-move">'
    + '<button class="mw-btn mw-btn--ghost" type="button" data-question-move="-1" aria-label="' + uiText.text("form.question.up") + '">' + icon("icon-chevron-up") + '</button>'
    + '<button class="mw-btn mw-btn--ghost" type="button" data-question-move="1" aria-label="' + uiText.text("form.question.down") + '">' + icon("icon-chevron-down") + '</button>'
    + '</span>'
    + '<button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-question-remove aria-label="' + uiText.text("form.question.remove") + '">' + icon("icon-x") + '</button>'
    + '<div class="form-question-options" data-question-options></div>';
  const title = row.querySelector<HTMLInputElement>("[data-question-title]")!;
  title.placeholder = uiText.text("form.question.title-placeholder");
  title.value = question.title || "";
  row.querySelector<HTMLSelectElement>("[data-question-type]")!.value = question.type || "text";
  row.querySelector<HTMLInputElement>("[data-question-required]")!.checked = Boolean(question.required);
  fillOptions(page, row, question.type, question.options);
  if (question.copy_of) {
    // Kept because this question was changed here and elsewhere at once: the other version, until the person edits or removes it.
    row.dataset.copyOf = question.copy_of;
    const mark = make("span", "mw-badge mw-badge--warning form-question-copy", uiText.text("form.question.copy-of"));
    mark.dataset.questionCopy = "true";
    row.prepend(mark);
  }
  return row;
};

export const renderQuestions = (page: FormPage, questions: readonly FormQuestion[] | undefined) => {
  page.questionsEl.replaceChildren();
  (questions || []).forEach((question) => page.questionsEl.append(renderQuestion(page, question)));
};

const TYPE_KEYS: Readonly<Record<string, string>> = {
  text: "form.type.text",
  singleChoice: "form.type.single",
  multiChoice: "form.type.multi",
  dropdown: "form.type.dropdown",
  rating: "form.type.rating",
  date: "form.type.date",
};

export const retitleQuestions = (page: FormPage) => {
  page.questionsEl.querySelectorAll<HTMLElement>("[data-form-question]").forEach((row) => {
    const title = row.querySelector<HTMLInputElement>("[data-question-title]");
    if (title) title.placeholder = uiText.text("form.question.title-placeholder");
    row.querySelectorAll<HTMLOptionElement>("[data-question-type] option").forEach((opt) => {
      if (Object.hasOwn(TYPE_KEYS, opt.value)) opt.textContent = uiText.text(TYPE_KEYS[opt.value]!);
    });
    const req = row.querySelector<HTMLElement>("[data-question-required] + span");
    if (req) req.textContent = uiText.text("form.question.required");
    row.querySelector('[data-question-move="-1"]')?.setAttribute("aria-label", uiText.text("form.question.up"));
    row.querySelector('[data-question-move="1"]')?.setAttribute("aria-label", uiText.text("form.question.down"));
    row.querySelector("[data-question-remove]")?.setAttribute("aria-label", uiText.text("form.question.remove"));
    const copy = row.querySelector<HTMLElement>("[data-question-copy]");
    if (copy) copy.textContent = uiText.text("form.question.copy-of");
    const addOpt = row.querySelector<HTMLElement>("[data-option-add]");
    if (addOpt) addOpt.textContent = uiText.text("form.option.add");
  });
};
