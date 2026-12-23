import { escapeHtml as esc, format, icon, listArg, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { HandedValue } from "../catalog.js";
import { isStepValue, OWN_VALUES, type AbilityStep, type JudgeStep, type StepValue, type ValueSource, type WorkflowStep } from "../shape.js";
import { abilityFor, type Ui } from "./page.js";

/** How a step reads: one sentence whose underlined words are what can be changed. */

/** A whole sentence with pieces of markup in it: the words stay one sentence in every language, and only the pieces are not escaped. */
export function sentence(words: (slots: Record<string, string>) => string, pieces: Record<string, string>): string {
  const names = Object.keys(pieces);
  return esc(words(Object.fromEntries(names.map((name, index) => [name, `\uE000${index}\uE001`])))).replace(/\uE000(\d+)\uE001/gu, (_, index: string) => pieces[names[Number(index)]!]!);
}

/** Several pieces of markup as the language lists things. */
const listed = (pieces: readonly string[]) => sentence(slots => format.list.text(Object.values(slots)), Object.fromEntries(pieces.map((piece, index) => [index, piece])));

/** What each step hands on, as a later blank can take it. */
export function handedBy(ui: Ui, step: WorkflowStep): readonly HandedValue[] {
  if (step.type === "ability") return abilityFor(ui, step)?.gives ?? [];
  const own = { "workflows.value.title": t.text("workflows.value.title"), "workflows.value.text": t.text("workflows.value.text"), "workflows.value.choice": t.text("workflows.value.choice") };
  const written: readonly HandedValue[] = step.type === "ai" && step.how === "write" ? [{ path: "title", type: "text", title: own["workflows.value.title"] }] : [];
  const parts: readonly HandedValue[] = step.type === "ai" && step.how === "write" ? (step.parts ?? []).map(part => ({ path: part.id, type: "text", title: part.title })) : [];
  return [...written, ...OWN_VALUES[step.type].map(({ path, key, type }) => ({ path, type, title: own[key as keyof typeof own] })), ...parts];
}

export const valueTitle = (ui: Ui, steps: readonly WorkflowStep[], value: StepValue): string => {
  const from = steps.find(step => step.step_id === value.step);
  return from && handedBy(ui, from).find(one => one.path === value.path)?.title || (value.path ? value.path.replaceAll("[]", "") : t.text("workflows.value.all"));
};

const number = (index: number) => `<span class="wf-num" aria-hidden="true">${index + 1}</span>`;

/** The word a blank shows: where its value comes from, or that it is still empty. */
function sourceWord(ui: Ui, steps: readonly WorkflowStep[], source: ValueSource | undefined): string {
  if (!source) return "";
  const from = (value: StepValue) => { const at = steps.findIndex(step => step.step_id === value.step); return (at < 0 ? "" : number(at)) + esc(valueTitle(ui, steps, value)); };
  if (isStepValue(source)) return from(source);
  if ("text" in source) return source.text.map(part => typeof part === "string" ? esc(part) : from(part)).join("");
  if (source.label) return esc(source.label);
  if (typeof source.value === "boolean") return source.value ? t("workflows.value.yes") : t("workflows.value.no");
  return typeof source.value === "string" ? esc(source.value) : source.value === null ? "" : esc(JSON.stringify(source.value));
}

/** One underlined word. `about` is what its menu changes; the step a value comes from is named so pointing at the word can light it. */
const word = (step: string, about: string, inner: string, from?: string) => `<button type="button" class="wf-word" data-wf="word" data-step="${esc(step)}" data-about="${esc(about)}"${from ? ` data-from="${esc(from)}"` : ""}`
  + ` aria-haspopup="dialog"${inner ? "" : " data-empty"}>${inner || t("workflows.say.choose")}</button>`;

const valueWord = (ui: Ui, steps: readonly WorkflowStep[], step: WorkflowStep, field: string, source: ValueSource | undefined) =>
  word(step.step_id, `value:${field}`, sourceWord(ui, steps, source), source && isStepValue(source) ? source.step : undefined);
const usesWord = (ui: Ui, steps: readonly WorkflowStep[], step: Exclude<WorkflowStep, AbilityStep>) =>
  word(step.step_id, "value:uses", listed(step.uses.map(use => sourceWord(ui, steps, use))), step.uses[0]?.step);

/** The condition of a judge step as its word reads, for the plain ones. */
export function testWords(test: NonNullable<JudgeStep["test"]>): string {
  const than = String(test.than ?? "");
  if (test.operator === "not_empty") return t.text("workflows.test.not-empty");
  if (test.operator === "empty") return t.text("workflows.test.empty");
  if (test.operator === "equals") return t.text("workflows.test.equals", { than });
  if (test.operator === "contains") return t.text("workflows.test.contains", { than });
  return test.operator === "at_least" ? t.text("workflows.test.at-least", { than }) : t.text("workflows.test.at-most", { than });
}

export function stepSentence(ui: Ui, steps: readonly WorkflowStep[], step: WorkflowStep): string {
  const id = step.step_id;
  if (step.type === "review") return sentence(slots => t.text("workflows.say.review", slots), { value: usesWord(ui, steps, step) });
  if (step.type === "ai") {
    const pieces = { who: word(id, "who", esc(step.role?.title || t.text("workflows.ai.assistant"))), value: usesWord(ui, steps, step),
      how: word(id, "doing", step.how === "work" ? t("workflows.ai.with-tools") : t("workflows.ai.straight")) };
    // Work answers with one text; only writing can be asked for in pieces.
    return step.how === "work" ? sentence(slots => t.text("workflows.say.ai-work", slots), pieces)
      : sentence(slots => t.text("workflows.say.ai", slots), { ...pieces, out: word(id, "out", listed(handedBy(ui, step).map(one => esc(one.title)))) });
  }
  if (step.type === "judge") {
    const value = usesWord(ui, steps, step);
    if (step.rule) return sentence(slots => t.text("workflows.say.judge-rule", slots), { value, rule: word(id, "how", esc(step.rule.title)), pass: word(id, "pass", listed((step.pass ?? []).map(esc))) });
    return sentence(slots => t.text("workflows.say.judge-test", slots), { value, test: word(id, "how", step.test ? esc(testWords(step.test)) : "") });
  }
  const ability = abilityFor(ui, step), subject = ability?.fields.find(field => field.subject)?.name;
  const thing = word(id, "swap", (step.subject ? icon("file") : icon("workflow")) + esc(step.subject?.title || step.group || step.title)), can = word(id, "swap", esc(ability?.title ?? step.title));
  const shown = ability ? ability.fields.filter(field => field.name !== subject || !step.subject).filter(field => field.required || step.input[field.name])
    : Object.keys(step.input).map(name => ({ name, title: name, required: false }));
  const more = ability?.fields.some(field => !field.required && !step.input[field.name]) ? word(id, "more", icon("plus")).replace('class="wf-word"', `class="wf-word wf-more" aria-label="${t("workflows.say.more")}" title="${t("workflows.say.more")}"`) : "";
  if (!shown.length) return sentence(slots => t.text("workflows.say.ability", slots), { thing, can }) + more;
  // Each blank reads "name value"; the list of them is laid out by the language.
  const pieces = shown.map(field => sentence(slots => t.text("workflows.say.blank", slots), { field: esc(field.title), value: valueWord(ui, steps, step, field.name, step.input[field.name]) }));
  const marks = pieces.map((_, index) => `\uE002${index}\uE003`);
  return sentence(slots => t.text("workflows.say.ability-with", { ...slots, blanks: listArg(marks) } as never), { thing, can }).replace(/\uE002(\d+)\uE003/gu, (_, index: string) => pieces[Number(index)]!) + more;
}
