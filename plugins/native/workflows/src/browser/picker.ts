import { escapeHtml as esc, icon, listArg, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Ability, HandedValue, ValueType } from "../catalog.js";
import { isStepValue, TEST_OPERATORS, type JudgeStep, type StepValue, type ValueSource, type WorkflowStep } from "../shape.js";
import { listsIn, numberOf, stepsBefore } from "../tree.js";
import { abilityFor, type PickedObject, type Ui } from "./page.js";
import { answersGone, answersOf, answerWords, handedBy, testWords } from "./words.js";

/** What opens under a word: the same rows everywhere, each a press. */

const row = (label: string, data: Record<string, string>, extra: { note?: string; glyph?: string; now?: boolean; off?: string } = {}) =>
  `<button type="button" class="wf-pick"${Object.entries(data).map(([name, value]) => ` data-${name}="${esc(value)}"`).join("")}${extra.now ? ' aria-current="true"' : ""}${extra.off ? ` aria-disabled="true" title="${esc(extra.off)}"` : ""}>`
  + `${extra.glyph ? icon(extra.glyph as "plus") : ""}<span>${esc(label)}</span>${extra.note || extra.now ? `<small>${extra.now ? icon("check") : esc(extra.note!)}</small>` : ""}</button>`;
const group = (label: string) => `<div class="wf-group">${esc(label)}</div>`;
/** Rows whose owner gave them no name a person would know come last, folded away: a press shows them. */
const folded = <T extends { readonly unnamed?: true }>(all: readonly T[], html: (one: T) => string, isNow: (one: T) => boolean = () => false): string => {
  const named = all.filter(one => !one.unnamed), rest = all.filter(one => one.unnamed);
  return named.map(html).join("") + (rest.length ? `<details class="wf-rest"${named.length && !rest.some(isNow) ? "" : " open"}><summary>${t("workflows.pick.unnamed", { count: rest.length })}</summary>${rest.map(html).join("")}</details>` : "");
};
const quiet = (words: string) => `<p class="wf-low wf-quiet">${words}</p>`;

/** What choosing an ability means, beside its name: that it changes something, or that it is shown before it goes out. */
const effectNote = (ability: Ability) => !ability.available ? ability.reason || t.text("workflows.step.action-unavailable") : ability.effect === "external_send" ? t.text("workflows.pick.asks") : ability.effect === "read" ? "" : t.text("workflows.pick.changes");
const abilityRow = (ability: Ability, name = ability.title) => row(name, { wf: "choose-ability", capability: ability.action.capability_id, provider: ability.action.provider_id },
  { note: effectNote(ability), ...(ability.available ? {} : { off: ability.reason || t.text("workflows.step.action-unavailable") }) });
/** The steps that are Workflows' own. */
const OWN = () => [["ai", "sparkles", t.text("workflows.step.ai"), t.text("workflows.pick.ai")], ["judge", "git-branch", t.text("workflows.pick.judge"), t.text("workflows.pick.judge-note")],
  ["review", "user", t.text("workflows.pick.review"), t.text("workflows.pick.review-note")],
  ["each", "list", t.text("workflows.step.each"), t.text("workflows.pick.each-note")]] as const;
/** A step done for each thing stands only in the workflow's own list. */
function ownHere(ui: Ui) {
  const { menu } = ui;
  const at = menu?.kind === "swap" ? menu.step : menu?.kind === "add" ? menu.after : null;
  const nested = menu?.kind === "add" && menu.inside || at && !ui.flow?.steps.some(step => step.step_id === at);
  return OWN().filter(([own]) => own !== "each" || !nested);
}
const ownRow = ([own, glyph, name, note]: ReturnType<typeof OWN>[number]) => row(name, { wf: "choose-own", own }, { glyph, note });

/** The abilities for one object: those of its owner that act on its kind and say which blank is the object. */
export const abilitiesOn = (ui: Ui, object: PickedObject) => (ui.abilities ?? []).filter(one => one.owner === object.owner && one.subject_kinds.includes(object.kind) && one.fields.some(field => field.subject));

const FOUND = 12;
/** A plugin of this project first, then a connected service, then what the platform itself does; a service nobody has connected comes last. */
const place = (one: Ability) => one.unconnected ? 3 : one.from === "plugin" ? 0 : one.from === "service" ? 1 : 2;
const providers = (abilities: readonly Ability[]) => [...new Map(abilities.map(one => [`${one.owner}\0${one.group}`, one])).values()];
/** The picture a plugin's own things go by. */
const glyphOf = (ui: Ui, owner: string, kind?: string) => { const kinds = ui.sources.find(source => source.owner === owner)?.kinds; return (kinds?.find(one => one.kind === kind) ?? kinds?.[0])?.glyph; };
const providerRow = (ui: Ui, one: Ability) => row(one.group, { wf: "within", owner: one.owner, group: one.group }, { glyph: one.icon ?? glyphOf(ui, one.owner) ?? (one.from === "service" ? "link" : "workflow") });
const back = (label: string) => `<button type="button" class="wf-pick wf-pick--back" data-wf="within-none">${icon("chevron-left")}<span>${esc(label)}</span></button>`;

/** Not everything there is has been looked through yet. */
const restHtml = (ui: Ui): string => ui.rest.length && ui.seeking ? quiet(t("workflows.pick.seeking"))
  : ui.rest.some(one => one.failed) ? quiet(t("workflows.pick.incomplete"))
  : ui.query.trim() && ui.rest.length ? quiet(t("workflows.pick.not-all")) : "";

/** The objects a workflow can start for when one changes. Those whose owner does not say which one it changed are named in one line, and found as such by their own name. */
function thingRows(ui: Ui): string {
  if (!ui.objects) return quiet(t("workflows.page.loading"));
  const query = ui.query.trim().toLocaleLowerCase(), now = ui.flow?.start?.watch, tells = (one: PickedObject) => ui.sources.some(source => source.owner === one.owner && source.kinds.some(kind => kind.kind === one.kind && kind.tells));
  const found = ui.objects.filter(one => !query || one.title.toLocaleLowerCase().includes(query) || one.group.toLocaleLowerCase().includes(query)).map(one => ({ one, can: tells(one) })).filter(({ can }) => can || query).sort((left, right) => Number(right.can) - Number(left.can)).slice(0, FOUND * 2);
  const away = [...new Set(ui.objects.filter(one => !tells(one)).map(one => one.group))];
  return (now && !query ? row(t.text("workflows.start.watch-none"), { wf: "watch-off" }, { glyph: "x" }) : "")
    + (found.map(({ one, can }) => row(one.title, { wf: "watch-thing", owner: one.owner, kind: one.kind, object: one.id }, { glyph: glyphOf(ui, one.owner, one.kind) ?? "file", note: can ? one.group : t.text("workflows.start.cannot-watch"), now: now?.owner === one.owner && now.kind === one.kind && now.id === one.id, ...(can ? {} : { off: t.text("workflows.start.cannot-watch-why", { owner: one.group }) }) })).join("") || (ui.rest.length && (query || ui.rest.some(one => one.failed)) ? "" : quiet(t("workflows.pick.none")))) + restHtml(ui) + (away.length && !query ? quiet(t("workflows.start.cannot-watch-of", { plugins: listArg(away) })) : "") + quiet(t("workflows.start.watch-hint"));
}

/** Step one of adding: a thing or a plugin; step two: what to do with it. Typing finds either at once. */
export function pickerRows(ui: Ui): string {
  if (ui.menu?.kind === "thing") return thingRows(ui);
  if (!ui.abilities) return quiet(t("workflows.page.loading"));
  const query = ui.query.trim().toLocaleLowerCase(), within = ui.within, has = (...texts: string[]) => texts.some(one => one.toLocaleLowerCase().includes(query));
  if (within?.more) {
    const all = providers(ui.abilities).filter(one => !query || has(one.group)), platform = all.filter(one => place(one) === 2), away = all.filter(one => one.unconnected);
    return back(t.text("workflows.pick.more")) + (platform.length ? group(t.text("workflows.pick.platform")) + `<div class="wf-columns wf-columns--flow">${platform.map(one => providerRow(ui, one)).join("")}</div>` : "")
      // Nothing of these runs before an account is there: they are named, so a person knows what connecting one would add.
      + (away.length ? group(t.text("workflows.pick.unconnected")) + quiet(t("workflows.pick.connect-first")) + `<p class="wf-away">${away.map(one => `<span>${esc(one.group)}</span>`).join("")}</p>` : "");
  }
  if (within) {
    const list = within.object ? abilitiesOn(ui, within.object) : ui.abilities.filter(one => one.group === within.group && one.owner === within.owner);
    return back(within.object?.title ?? within.group) + (list.filter(one => !query || has(one.title, one.description)).map(one => abilityRow(one)).join("") || quiet(t("workflows.pick.nothing-on")));
  }
  if (query) {
    const found = ui.abilities.filter(one => has(one.group, one.title, one.description)).sort((left, right) => place(left) - place(right)).slice(0, FOUND), things = (ui.objects ?? []).filter(one => has(one.title)).slice(0, FOUND);
    const rows = ownHere(ui).filter(([, , name, note]) => has(name, note)).map(ownRow).join("") + found.map(one => abilityRow(one, t.text("workflows.pick.of", { group: one.group, ability: one.title }))).join("") + things.map(one => objectRow(ui, one)).join("");
    return (rows || (ui.rest.length ? "" : quiet(t("workflows.pick.none")))) + restHtml(ui);
  }
  // What the project's plugins keep comes before the platform's own things.
  const mine = (object: PickedObject) => ui.abilities!.some(one => one.owner === object.owner && one.from === "plugin");
  const all = providers(ui.abilities), near = all.filter(one => place(one) < 2).sort((left, right) => place(left) - place(right)), things = (ui.objects ?? []).filter(one => abilitiesOn(ui, one).length).sort((left, right) => Number(!mine(left)) - Number(!mine(right)));
  const plugins = near.map(one => providerRow(ui, one)).join("") + (all.length > near.length ? row(t.text("workflows.pick.more"), { wf: "within-more" }, { glyph: "more" }) : "");
  // An empty workflow starts from a thing or a plugin; what works on earlier results comes once there is one, or by its name.
  return (ui.flow?.steps.length ? ownHere(ui).map(ownRow).join("") : "") + (things.length
    ? `${plugins ? '<button type="button" class="mw-btn mw-btn--secondary wf-providers" data-wf="providers">' + t("workflows.pick.by-plugin") + '</button>' : ""}<div class="wf-columns"><div>${group(t.text("workflows.pick.things"))}${things.slice(0, FOUND).map(one => objectRow(ui, one)).join("")}</div><div data-wf-providers>${group(t.text("workflows.pick.plugins"))}${plugins}</div></div>`
    : `${group(t.text("workflows.pick.plugins"))}<div class="wf-columns wf-columns--flow">${plugins}</div>`) + restHtml(ui);
}
const objectRow = (ui: Ui, object: PickedObject) => row(object.title, { wf: "within-object", owner: object.owner, kind: object.kind, object: object.id }, { glyph: glyphOf(ui, object.owner, object.kind) ?? "file", note: object.group });

export const pickerHtml = (ui: Ui, inline = false) => { const find = ui.menu?.kind === "thing" ? t("workflows.start.find") : t("workflows.pick.find"); return `<input class="mw-input" type="search" data-wf-query autocomplete="off" placeholder="${find}" aria-label="${find}" value="${esc(ui.query)}">${inline ? `<button type="button" class="wf-say-it" data-wf="ask-assistant">${icon("sparkles")}<span>${t(ui.flow ? "workflows.page.ask-assistant" : "workflows.page.create-and-ask")}</span></button>` : ""}<div data-wf-rows>${pickerRows(ui)}</div>`; };

// ── One blank ──

const stepsWithin = (list: readonly WorkflowStep[], id: string): boolean => stepsBefore(list, id) !== undefined;
/** Whether a value can go into a blank: words take anything that reads as words, any other blank only its own type. */
const fits = (value: HandedValue, wants: ValueType | undefined) => wants === undefined || wants === value.type || wants === "text" && value.type !== "object";
const same = (left: ValueSource | undefined, right: StepValue) => !!left && isStepValue(left) && left.step === right.step && left.path === right.path;

export function valueMenu(ui: Ui, steps: readonly WorkflowStep[], step: WorkflowStep, fieldName: string): string {
  const before = stepsBefore(steps, step.step_id) ?? [], field = step.type === "ability" ? abilityFor(ui, step)?.fields.find(one => one.name === fieldName) : undefined;
  const now = step.type === "ability" && Object.hasOwn(step.input, fieldName) ? step.input[fieldName] : undefined, chosen = step.type === "ability" ? [] : step.uses;
  const earlier = before.map(from => {
    // A whole thing is for something to read through; shown to the person, or compared, it is one part of it.
    const parts = step.type === "review" || step.type === "judge" && !step.rule;
    const values = handedBy(ui, steps, from, step.step_id).filter(value => step.type === "each" ? value.type === "list" && !value.path.includes("[]") : fits(value, field?.type) && !(parts && value.type === "object"));
    const isNow = (value: HandedValue) => same(now, { step: from.step_id, path: value.path }) || chosen.some(use => use.step === from.step_id && use.path === value.path);
    return values.length ? group(t.text("workflows.pick.from-step", { step: numberOf(steps, from.step_id)! })) + folded(values, value => row(value.title, { wf: "take", from: from.step_id, path: value.path }, { now: isNow(value) }), isNow) : "";
  }).join("");
  // A path that ends before this step: what was done on it cannot be read here.
  const apart = before.some(from => listsIn(from).some(list => list.length && !stepsWithin(list, step.step_id))) ? quiet(t("workflows.pick.apart")) : "";
  const nothing = (earlier ? "" : quiet(t("workflows.pick.nothing-before"))) + apart;
  if (step.type !== "ability") return earlier + nothing;
  const fixed = now && !isStepValue(now) && "value" in now ? now.value : undefined, words = now && "text" in now ? now.text.map(part => typeof part === "string" ? part : "").join("") : typeof fixed === "string" || typeof fixed === "number" ? String(fixed) : "";
  if (field?.choices) return field.choices.map(choice => row(String(choice), { wf: "fix", json: JSON.stringify(choice) }, { now: fixed === choice })).join("") + earlier;
  if (field?.type === "boolean") return [true, false].map(choice => row(choice ? t.text("workflows.value.yes") : t.text("workflows.value.no"), { wf: "fix", json: String(choice) }, { now: fixed === choice })).join("") + earlier;
  // An object is picked by its name; its own id is what the blank is filled with.
  const things = field?.subject && ui.objects ? ui.objects.filter(one => one.owner === abilityFor(ui, step)!.owner && abilityFor(ui, step)!.subject_kinds.includes(one.kind)) : [];
  const typed = field?.type === "list" || field?.type === "object" ? "" : `<form class="wf-type" data-wf-type><input class="mw-input" name="fixed"${field?.type === "number" ? ' type="number" step="any"' : ""} value="${esc(words)}" placeholder="${t("workflows.pick.fixed")}" aria-label="${t("workflows.pick.fixed")}"><button class="mw-btn mw-btn--secondary mw-btn--sm">${t("workflows.pick.use")}</button></form>`;
  return things.map(one => row(one.title, { wf: "fix", json: JSON.stringify(one.id), label: one.title }, { glyph: "file", now: fixed === one.id })).join("") + earlier + nothing + typed;
}

// ── Who does an AI step, how, and what it hands on ──

const sameRole = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
export function whoMenu(ui: Ui, step: WorkflowStep): string {
  if (step.type !== "ai") return "";
  return row(t.text("workflows.ai.assistant"), { wf: "role", role: "" }, { glyph: "sparkles", now: !step.role })
    + (ui.roles?.[step.how] ?? []).map(({ role, title, plugin, available }, index) => row(title, { wf: "role", role: String(index) }, { glyph: "user", note: plugin ?? (role.kind === "project" ? t.text("workflows.ai.in-project") : ""),
      now: sameRole(role, step.role?.ref), ...(available ? {} : { off: t.text("workflows.ai.role-off") }) })).join("");
}

export function doingMenu(step: WorkflowStep): string {
  if (step.type !== "ai") return "";
  return row(t.text("workflows.ai.straight-label"), { wf: "doing", how: "write" }, { note: t.text("workflows.ai.straight-note"), now: step.how === "write" })
    + row(t.text("workflows.ai.with-tools-label"), { wf: "doing", how: "work" }, { note: t.text("workflows.ai.with-tools-note"), now: step.how === "work" }) + quiet(t("workflows.ai.with-tools-hint"));
}

export function outMenu(step: WorkflowStep): string {
  if (step.type !== "ai") return "";
  const parts = (step.parts ?? []).map(part => row(part.title, { wf: "part-off", part: part.id }, { glyph: "x", note: t.text("workflows.ai.part-off") })).join("");
  return group(t.text("workflows.ai.always")) + quiet(t("workflows.ai.title-and-text")) + group(t.text("workflows.ai.parts")) + parts
    + `<form class="wf-type" data-wf-part><input class="mw-input" name="part" required placeholder="${t("workflows.ai.part-name")}" aria-label="${t("workflows.ai.part-name")}"><button class="mw-btn mw-btn--secondary mw-btn--sm">${t("workflows.ai.part-add")}</button></form>`;
}

// ── How to decide ──

export function howMenu(ui: Ui, step: WorkflowStep): string {
  if (step.type !== "judge") return "";
  const plain = TEST_OPERATORS.filter(operator => operator === "empty" || operator === "not_empty").map(operator => row(testWords({ operator }), { wf: "test", operator }, { now: step.test?.operator === operator })).join("");
  const compared = (["at_least", "at_most", "equals", "contains"] as const);
  const names = { at_least: t.text("workflows.test.at-least-label"), at_most: t.text("workflows.test.at-most-label"), equals: t.text("workflows.test.equals-label"), contains: t.text("workflows.test.contains-label") };
  const chosen = step.test && compared.includes(step.test.operator as "equals") ? step.test.operator : "at_least";
  const typed = `<form class="wf-type" data-wf-test><select class="mw-input" name="operator" aria-label="${t("workflows.test.compare")}">${compared.map(one => `<option value="${one}"${one === chosen ? " selected" : ""}>${esc(names[one])}</option>`).join("")}</select>`
    + `<input class="mw-input" name="than" required value="${esc(step.test?.than ?? "")}" aria-label="${t("workflows.test.than")}"><button class="mw-btn mw-btn--secondary mw-btn--sm">${t("workflows.pick.use")}</button></form>`;
  const rules = (ui.rules ?? []).map(rule => row(rule.title, { wf: "rule", capability: rule.action.capability_id, provider: rule.action.provider_id },
    { now: step.rule?.capability_id === rule.action.capability_id && step.rule.provider_id === rule.action.provider_id, note: rule.reason ?? "", ...(rule.available ? {} : { off: rule.reason ?? "" }) })).join("");
  return group(t.text("workflows.test.plain")) + plain + typed + group(t.text("workflows.test.rules")) + (rules || quiet(t("workflows.test.no-rules")));
}

export function passMenu(ui: Ui, step: WorkflowStep): string {
  if (step.type !== "judge" || !step.rule) return "";
  return answersOf(ui, step).map(choice => row(choice, { wf: "pass", choice }, { now: step.pass?.includes(choice) ?? false })).join("") + goneRows(ui, step, step.pass ?? [], choice => ({ wf: "pass", choice }));
}
/** Chosen answers the rule no longer gives, each a press to take off. */
const goneRows = (ui: Ui, step: JudgeStep, chosen: readonly string[], data: (answer: string) => Record<string, string>) =>
  answersGone(ui, step, chosen).map(answer => row(answer, data(answer), { glyph: "x", note: t.text("workflows.path.answer-gone") })).join("");

/** Which answers take one path. An answer that is on another comes over from there. */
export function answersMenu(ui: Ui, step: WorkflowStep, pathId: string): string {
  if (step.type !== "judge" || !step.paths) return "";
  const other = (answer: string) => step.paths!.findIndex(path => path.path_id !== pathId && path.when.includes(answer)), mine = step.paths.find(path => path.path_id === pathId)?.when ?? [];
  return group(t.text("workflows.path.choose")) + answersOf(ui, step).map(answer => row(answerWords(step, answer), { wf: "path-answer", answer }, { now: mine.includes(answer),
    note: other(answer) >= 0 ? t.text("workflows.path.in-other", { path: other(answer) + 1 }) : "" })).join("") + goneRows(ui, step, mine, answer => ({ wf: "path-answer", answer })) + row(t.text("workflows.path.remove"), { wf: "path-off" }, { glyph: "x" });
}
/** Which things of the list a step is done for: those no run did before, or every one each time. */
export function onlyMenu(step: WorkflowStep): string {
  if (step.type !== "each") return "";
  return row(t.text("workflows.each.new"), { wf: "only", only: "new" }, { now: !step.all }) + row(t.text("workflows.each.all"), { wf: "only", only: "all" }, { now: !!step.all }) + quiet(t("workflows.each.what-counts"));
}
export function otherwiseMenu(step: WorkflowStep): string {
  if (step.type !== "judge") return "";
  return row(t.text("workflows.path.end"), { wf: "otherwise", then: "end" }, { now: step.otherwise !== "show" }) + row(t.text("workflows.path.show"), { wf: "otherwise", then: "show" }, { now: step.otherwise === "show" });
}

/** The blanks an ability can also take: choosing one adds it to the sentence, empty. */
export function moreMenu(ui: Ui, step: WorkflowStep): string {
  if (step.type !== "ability") return "";
  return folded((abilityFor(ui, step)?.fields ?? []).filter(field => !field.required && !Object.hasOwn(step.input, field.name) && !(field.subject && step.subject)), field => row(field.title, { wf: "also", field: field.name }));
}

/** What starts it besides the person's own press. With nothing chosen only they do. */
export const startMenu = (ui: Ui): string => group(t.text("workflows.start.pick")) + row(t.text("workflows.start.pick-time"), { wf: "start-time" }, { glyph: "clock", note: t.text("workflows.start.pick-time-note"), now: !!ui.flow?.start?.time })
  + row(t.text("workflows.start.pick-watch"), { wf: "start-watch" }, { glyph: "eye", note: t.text("workflows.start.pick-watch-note"), now: !!ui.flow?.start?.watch }) + quiet(t("workflows.start.pick-hint"));

/** `steps` is the list the step stands in: the workflow's own, or that of a path. */
export function stepMenu(steps: readonly WorkflowStep[], step: WorkflowStep): string {
  const index = steps.indexOf(step);
  return (index > 0 ? row(t.text("workflows.menu.up"), { wf: "move", by: "-1" }, { glyph: "chevron-up" }) : "") + (index < steps.length - 1 ? row(t.text("workflows.menu.down"), { wf: "move", by: "1" }, { glyph: "chevron-down" }) : "")
    + row(t.text("workflows.menu.below"), { wf: "add", after: step.step_id }, { glyph: "plus" }) + row(t.text("workflows.menu.remove"), { wf: "remove" }, { glyph: "x" });
}

export type { PickedObject };
