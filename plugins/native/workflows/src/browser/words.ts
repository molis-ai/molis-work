import { escapeHtml as esc, format, icon, listArg, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { HandedValue } from "../catalog.js";
import { isStepValue, OWN_VALUES, TEST_ANSWERS, type AbilityStep, type AiStep, type EachStep, type JudgePath, type JudgeStep, type StepValue, type ValueSource, type WorkflowStep } from "../shape.js";
import { flatSteps, listsAround, numberOf } from "../tree.js";
import { abilityFor, type Ui } from "./page.js";

/** How a step reads: one sentence whose underlined words are what can be changed. */

/** A whole sentence with pieces of markup in it: the words stay one sentence in every language, and only the pieces are not escaped. */
export function sentence(words: (slots: Record<string, string>) => string, pieces: Record<string, string>): string {
  const names = Object.keys(pieces);
  return esc(words(Object.fromEntries(names.map((name, index) => [name, `\uE000${index}\uE001`])))).replace(/\uE000(\d+)\uE001/gu, (_, index: string) => pieces[names[Number(index)]!]!);
}

/** Several pieces of markup as the language lists things. */
const listed = (pieces: readonly string[]) => sentence(slots => format.list.text(Object.values(slots)), Object.fromEntries(pieces.map((piece, index) => [index, piece])));

/** What is known of the list a step is done for each thing of. */
export function listFor(ui: Ui, steps: readonly WorkflowStep[], step: EachStep) {
  const [use] = step.uses, from = use && flatSteps(steps).find(one => one.step_id === use.step);
  return from?.type === "ability" ? abilityFor(ui, from)?.lists.find(list => list.path === use!.path) : undefined;
}
/** What one thing of that list holds, for the steps inside: the thing itself, and each part of it. */
export const heldBy = (ui: Ui, steps: readonly WorkflowStep[], step: EachStep): readonly HandedValue[] => {
  const gives = listFor(ui, steps, step)?.gives ?? [], title = t.text("workflows.value.item");
  return gives.length ? [{ path: "item", type: "object", title }, ...gives] : [{ path: "item", type: "text", title }];
};

/** What each step hands on, as a blank of the step `reader` can take it: inside a step done for each thing, that is the thing at hand. */
export function handedBy(ui: Ui, steps: readonly WorkflowStep[], step: WorkflowStep, reader: string): readonly HandedValue[] {
  if (step.type === "ability") return abilityFor(ui, step)?.gives ?? [];
  if (step.type === "each" && listsAround(steps, reader).includes(step.steps)) return heldBy(ui, steps, step);
  return ownOf(step);
}
function ownOf(step: Exclude<WorkflowStep, AbilityStep>): readonly HandedValue[] {
  const own = { "workflows.value.done": t.text("workflows.value.done"), "workflows.value.skipped": t.text("workflows.value.skipped"), "workflows.value.title": t.text("workflows.value.title"), "workflows.value.text": t.text("workflows.value.text"), "workflows.value.choice": t.text("workflows.value.choice") };
  const written: readonly HandedValue[] = step.type === "ai" && step.how === "write" ? [{ path: "title", type: "text", title: own["workflows.value.title"] }] : [];
  const parts: readonly HandedValue[] = step.type === "ai" && step.how === "write" ? (step.parts ?? []).map(part => ({ path: part.id, type: "text", title: part.title })) : [];
  return [...written, ...OWN_VALUES[step.type].map(({ path, key, type }) => ({ path, type, title: own[key as keyof typeof own] })), ...parts];
}

export const valueTitle = (ui: Ui, steps: readonly WorkflowStep[], value: StepValue): string => {
  const from = flatSteps(steps).find(step => step.step_id === value.step);
  const gives = !from ? [] : from.type === "ability" ? abilityFor(ui, from)?.gives ?? [] : from.type === "each" && value.path.startsWith("item") ? heldBy(ui, steps, from) : ownOf(from);
  return gives.find(one => one.path === value.path)?.title || (value.path ? value.path.replaceAll("[]", "") : t.text("workflows.value.all"));
};

const number = (at: string | undefined) => at ? `<span class="wf-num" role="img" aria-label="${t("workflows.pick.from-step", { step: at })}">${esc(at)}</span>` : "";

/** The word a blank shows: where its value comes from, or that it is still empty. */
function sourceWord(ui: Ui, steps: readonly WorkflowStep[], source: ValueSource | undefined): string {
  if (!source) return "";
  const from = (value: StepValue) => number(numberOf(steps, value.step)) + esc(valueTitle(ui, steps, value));
  if (isStepValue(source)) return from(source);
  if ("text" in source) return source.text.map(part => typeof part === "string" ? esc(part) : from(part)).join("");
  if (source.label) return esc(source.label);
  if (typeof source.value === "boolean") return source.value ? t("workflows.value.yes") : t("workflows.value.no");
  return typeof source.value === "string" ? esc(source.value) : source.value === null ? "" : esc(JSON.stringify(source.value));
}

/** One underlined word. `about` is what its menu changes; the step a value comes from is named so pointing at the word can light it. */
export const word = (step: string, about: string, inner: string, from?: string) => `<button type="button" class="wf-word" data-wf="word" data-step="${esc(step)}" data-about="${esc(about)}"${from ? ` data-from="${esc(from)}"` : ""}`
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

/** What a judge step can answer: what its rule says it can, or whether a comparison holds. While the rule is not known, the answers chosen for it. */
export function answersOf(ui: Ui, step: JudgeStep): readonly string[] {
  if (!step.rule) return TEST_ANSWERS;
  const rule = ui.rules?.find(one => one.action.capability_id === step.rule!.capability_id && one.action.provider_id === step.rule!.provider_id);
  return rule?.choices ?? [...new Set([...step.pass ?? [], ...(step.paths ?? []).flatMap(path => path.when)])];
}
/** Of the answers chosen here, those the rule no longer gives. */
export const answersGone = (ui: Ui, step: JudgeStep, chosen: readonly string[]) => chosen.filter(answer => !answersOf(ui, step).includes(answer));
export const answerWords = (step: JudgeStep, answer: string): string => step.rule ? answer : answer === "yes" ? t.text("workflows.path.yes") : t.text("workflows.path.no");
const answersWords = (step: JudgeStep, answers: readonly string[]) => listed(answers.map(answer => esc(answerWords(step, answer))));

/** Which answers take this path, as the first words of it. */
export const pathSentence = (step: JudgeStep, path: JudgePath) => sentence(slots => t.text("workflows.path.when", slots), { answers: word(step.step_id, `answers:${path.path_id}`, answersWords(step, path.when)) });
/** The answers no path takes yet. */
export const answersLeft = (ui: Ui, step: JudgeStep) => answersOf(ui, step).filter(answer => !step.paths?.some(path => path.when.includes(answer)));
/** What becomes of the answers no path takes. A comparison that has a path for both has no other; a rule can still be unsure. */
export function restSentence(ui: Ui, step: JudgeStep): string {
  const rest = answersLeft(ui, step);
  if (!rest.length && !step.rule) return "";
  const then = word(step.step_id, "otherwise", step.otherwise === "show" ? t("workflows.path.show") : t("workflows.path.end"));
  return rest.length ? sentence(slots => t.text("workflows.path.else-with", slots), { then, rest: answersWords(step, rest) }) : sentence(slots => t.text("workflows.path.else", slots), { then });
}

/** Who does it. A role that a plugin brings is named under that plugin: work with tools may be done there. */
function roleName({ roles }: Ui, { role }: AiStep): string {
  // By the plugin, not by the role, which may be offered no more.
  const from = role?.ref?.kind === "plugin" ? role.ref.plugin_id : undefined, brought = [...roles?.work ?? [], ...roles?.write ?? []].find(one => one.role.kind === "plugin" && one.role.plugin_id === from)?.plugin;
  return role ? [...(brought ? [brought] : []), role.title].join(" · ") : t.text("workflows.ai.assistant");
}

export function stepSentence(ui: Ui, steps: readonly WorkflowStep[], step: WorkflowStep): string {
  const id = step.step_id;
  if (step.type === "review") return sentence(slots => t.text("workflows.say.review", slots), { value: usesWord(ui, steps, step) });
  if (step.type === "ai") {
    const pieces = { who: word(id, "who", esc(roleName(ui, step))), value: usesWord(ui, steps, step),
      how: word(id, "doing", step.how === "work" ? t("workflows.ai.with-tools") : t("workflows.ai.straight")) };
    // Work answers with one text; only writing can be asked for in pieces.
    return step.how === "work" ? sentence(slots => t.text("workflows.say.ai-work", slots), pieces)
      : sentence(slots => t.text("workflows.say.ai", slots), { ...pieces, out: word(id, "out", listed(ownOf(step).map(one => esc(one.title)))) });
  }
  if (step.type === "each") {
    // A list that tells its things apart is gone through once for each; of any other nothing says what was done, so the word is no choice.
    const known = listFor(ui, steps, step)?.known !== false, only = step.all || !known ? t("workflows.each.all") : t("workflows.each.new");
    return sentence(slots => t.text("workflows.say.each", slots), { value: usesWord(ui, steps, step), only: known ? word(id, "only", only) : only });
  }
  if (step.type === "judge") {
    const value = usesWord(ui, steps, step);
    if (step.paths) return step.rule ? sentence(slots => t.text("workflows.say.paths-rule", slots), { value, rule: word(id, "how", esc(step.rule.title)) })
      : sentence(slots => t.text("workflows.say.paths-test", slots), { value, test: word(id, "how", step.test ? esc(testWords(step.test)) : "") });
    if (step.rule) return sentence(slots => t.text("workflows.say.judge-rule", slots), { value, rule: word(id, "how", esc(step.rule.title)), pass: word(id, "pass", listed((step.pass ?? []).map(esc))) });
    return sentence(slots => t.text("workflows.say.judge-test", slots), { value, test: word(id, "how", step.test ? esc(testWords(step.test)) : "") });
  }
  const ability = abilityFor(ui, step), subject = ability?.fields.find(field => field.subject)?.name;
  const thing = word(id, "swap", (step.subject ? icon("file") : icon("workflow")) + esc(step.subject?.title || step.group || step.title)), can = word(id, "swap", esc(ability?.title ?? step.title));
  const shown = ability ? ability.fields.filter(field => field.name !== subject || !step.subject).filter(field => field.required || Object.hasOwn(step.input, field.name))
    : Object.keys(step.input).map(name => ({ name, title: name, required: false }));
  const more = ability?.fields.some(field => !field.required && !Object.hasOwn(step.input, field.name) && !(field.subject && step.subject)) ? word(id, "more", icon("plus")).replace('class="wf-word"', `class="wf-word wf-more" aria-label="${t("workflows.say.more")}" title="${t("workflows.say.more")}"`) : "";
  if (!shown.length) return sentence(slots => t.text("workflows.say.ability", slots), { thing, can }) + more;
  // Each blank reads "name value"; the list of them is laid out by the language.
  const pieces = shown.map(field => sentence(slots => t.text("workflows.say.blank", slots), { field: esc(field.title), value: valueWord(ui, steps, step, field.name, Object.hasOwn(step.input, field.name) ? step.input[field.name] : undefined) }));
  const marks = pieces.map((_, index) => `\uE002${index}\uE003`);
  return sentence(slots => t.text("workflows.say.ability-with", { ...slots, blanks: listArg(marks) } as never), { thing, can }).replace(/\uE002(\d+)\uE003/gu, (_, index: string) => pieces[Number(index)]!) + more;
}
