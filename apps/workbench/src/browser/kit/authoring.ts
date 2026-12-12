import { bothWord, sceneWord, skillScenes } from "./scenes.js";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SkillAuthoredFields, SkillAuthoredSource, SkillFieldsProposal, SkillCatalogEntry, SkillScope } from "@molis-ai/molis-work-contracts/services/skills";
import { renderTextCount } from "@molis-ai/molis-work-design-system/capability-pack";
import { renderToggleGroup } from "@molis-ai/molis-work-design-system/navigation";
import { renderAlert, renderSpinner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { act, button, esc, readText } from "./common.js";
import type { Fields } from "./editor.js";

// Writing a Skill of one's own on the 「能力包」 page (specs/prologue-strategies/skill.md §10, batch 41; 定样 docs/design/skill-authoring,
// scheme B): one sentence the assistant drafts from, or 「我自己写」, then the form (workshop.ts), saved with one press: this keeps the
// sentence before a new Skill, the form's fields, what the form itself can tell, and whose a Skill is.

type Field = keyof SkillAuthoredFields;
export interface SkillWritingLimits { chars: number }

/** A new Skill before its form: the one sentence, and where it will live. */
export interface Asking { scope: SkillScope; intent: string; busy?: boolean; failure?: string }

const page = globalThis as typeof globalThis & { molisWorkRequest: UiRequest };
const lineCount = (text: string) => text ? text.split("\n").length : 0;

const settingsPath = (project: string, path: string) => (project ? `/projects/${encodeURIComponent(project)}` : "") + `/api/skills/${path}`;
const writingPath = (project: string, path: string) => `/projects/${encodeURIComponent(project || "personal")}/api/plugin-trust/skills/authored/${path}`;
export const readSource = (project: string, skill: SkillCatalogEntry) => page.molisWorkRequest<SkillAuthoredSource>(settingsPath(project, "source"), { body: { ref: skill.ref } });
/** A Skill's state is kept per place it is used in: `scope` is that place (by default the layer of the open settings page). */
export const setState = (project: string, skill: SkillCatalogEntry, state: SkillCatalogEntry["state"], scope: SkillCatalogEntry["pack"]["scope"] = project ? "project" : "home") =>
  page.molisWorkRequest<SkillCatalogEntry>(settingsPath(project, "set"), { body: { scope, install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, state } });
export const removeSkill = (project: string, skill: SkillCatalogEntry) =>
  page.molisWorkRequest<{ remaining: number }>(writingPath(project, "remove"), { body: { scope: skill.pack.scope, skill_id: skill.ref.skill_id } });
/** One sentence into a form's fields: the assistant's first draft, which the person edits from there. */
export const draftFromSentence = (project: string, intent: string) => page.molisWorkRequest<SkillFieldsProposal>(writingPath(project, "draft"), { body: { intent: intent.trim() } });

/** A Skill's writable fields alone, to start the form from what was read, or to put a deleted one back. */
export const fieldsOfSource = (source: SkillAuthoredSource): SkillAuthoredFields => ({ name: source.name, description: source.description, applies_to: source.applies_to, body: source.body,
  ...(source.when_not_to_use ? { when_not_to_use: source.when_not_to_use } : {}), ...(source.argument_hint ? { argument_hint: source.argument_hint } : {}) });

/** What the form itself can tell before saving (same-name Skills are allowed, identified by unique UUID). */
export function check(fields: Fields, limits: SkillWritingLimits): Partial<Record<Field, string>> {
  const { name, description, body } = fields, errors: Partial<Record<Field, string>> = {};
  if (!name.trim()) errors.name = readText("workbench.skill-authoring.error-name");
  if (!description.trim()) errors.description = readText("workbench.skill-authoring.error-description");
  if (!body.trim()) errors.body = readText("workbench.skill-authoring.error-body");
  else if (body.length > limits.chars) errors.body = readText("workbench.skill-authoring.error-long", { n: limits.chars });
  return errors;
}

export const countOf = (body: string, limits: SkillWritingLimits) => {
  const lines = lineCount(body), chars = body.length;
  return { text: readText("workbench.skill-authoring.count", { l: lines, c: chars, mc: limits.chars }), over: chars > limits.chars };
};

/** The sentence before a new Skill's form: the assistant drafts from it, or the person writes it themself. */
export function askingMarkup(a: Asking, inProject: boolean): string {
  const failed = a.failure ? renderAlert({ title: readText("workbench.skill-authoring.draft-failed"), body: a.failure, tone: "danger", role: "alert", className: "au-failure", attrs: { tabindex: -1 } }) : "";
  const scope = inProject ? toggles(readText("workbench.skill-authoring.where"), "scope", a.scope, [["project", readText("workbench.skill-authoring.scope-project")], ["home", readText("workbench.skill-authoring.scope-home")]], Boolean(a.busy)) : "";
  return `<div class="au-ask" data-au><h3 tabindex="-1" id="au-title">${esc(readText("workbench.skill-authoring.ask-title"))}</h3><p class="kit-note">${esc(readText("workbench.skill-authoring.ask-about"))}</p>${failed}
    <textarea class="mw-textarea" data-slot="textarea" rows="4" data-au-field="intent" aria-labelledby="au-title" placeholder="${esc(readText("workbench.skill-authoring.ask-placeholder"))}"${a.busy ? " disabled" : ""}>${esc(a.intent)}</textarea>
    ${a.busy ? `<p class="au-drafting" role="status">${renderSpinner()}<span>${esc(readText("workbench.skill-authoring.drafting"))}</span></p>` : ""}${scope}
    <div class="au-actions">${button(readText("workbench.skill-authoring.draft"), { variant: "primary", icon: "sparkles", attrs: act("au-draft"), disabled: a.busy || !a.intent.trim() })}${button(readText("workbench.skill-authoring.write-myself"), { attrs: act("au-self"), disabled: a.busy })}${
      button(readText("common.control.cancel"), { variant: "ghost", attrs: act("au-drop"), disabled: a.busy })}</div></div>`;
}

function field(errors: Partial<Record<Field, string>>, name: Field, label: string, hint: string, control: string): string {
  const error = errors[name];
  return `<div class="mw-field au-field"><label class="mw-field__label" for="au-${name}">${esc(label)}</label>${control}<small class="mw-field__hint" id="au-${name}-hint">${esc(hint)}</small>${
    error ? `<p class="mw-field__error" id="au-${name}-error" data-au-error="${name}">${esc(error)}</p>` : ""}</div>`;
}
const control = (fields: Fields, errors: Partial<Record<Field, string>>, name: Exclude<Field, "applies_to">, rows: number, disabled: boolean) => {
  const common = `id="au-${name}" data-au-field="${name}" aria-describedby="au-${name}-hint${errors[name] ? ` au-${name}-error" aria-invalid="true` : ""}"${disabled ? " disabled" : ""}`;
  return rows ? `<textarea class="mw-textarea${name === "body" ? " au-body" : ""}" data-slot="textarea" rows="${rows}" ${common}>${esc(fields[name])}</textarea>`
    : `<input class="mw-input" data-slot="input" type="text" autocomplete="off" value="${esc(fields[name])}" ${common}>`;
};
const toggles = (label: string, name: "applies" | "scope", current: string, items: ReadonlyArray<readonly [string, string]>, disabled: boolean, error?: string) =>
  `<div class="au-field"><span class="mw-field__label">${esc(label)}</span>${renderToggleGroup({
    label, items: items.map(([value, word]) => ({ value, label: word, current: value === current, attrs: { ...act(`au-${name}`, value), disabled } })),
  })}${error ? `<p class="mw-field__error" id="au-${name}-error" data-au-error="${name === "applies" ? "applies_to" : name}">${esc(error)}</p>` : ""}</div>`;

/** The form: the same fields a Skill has, with the body's count. */
export function fieldsMarkup(fields: Fields, errors: Partial<Record<Field, string>>, limits: SkillWritingLimits, disabled: boolean, scope?: SkillScope): string {
  const count = countOf(fields.body, limits);
  return `${field(errors, "name", readText("workbench.skill-authoring.name"), readText("workbench.skill-authoring.name-hint"), control(fields, errors, "name", 0, disabled))}
    ${field(errors, "description", readText("workbench.skill-authoring.when"), readText("workbench.skill-authoring.when-hint"), control(fields, errors, "description", 3, disabled))}
    ${field(errors, "when_not_to_use", readText("workbench.skill-authoring.when-not"), readText("workbench.skill-authoring.when-not-hint"), control(fields, errors, "when_not_to_use", 2, disabled))}
    ${toggles(readText("workbench.skill-authoring.for"), "applies", fields.applies_to, [["assistant", sceneWord("assistant")], ...skillScenes(scope).map(row => [row.scene, row.name] as [string, string]), ["both", bothWord(scope)]], disabled, errors.applies_to)}
    <div class="mw-field au-field"><label class="mw-field__label" for="au-body">${esc(readText("workbench.skill-authoring.body"))}</label>${control(fields, errors, "body", 16, disabled)}${
      renderTextCount({ hint: readText("workbench.skill-authoring.body-hint"), hintId: "au-body-hint", count: count.text, over: count.over, attrs: { "data-au-count": true } })}${errors.body ? `<p class="mw-field__error" id="au-body-error" data-au-error="body">${esc(errors.body)}</p>` : ""}</div>
    <details class="au-more"${fields.argument_hint || errors.argument_hint ? " open" : ""}><summary>${esc(readText("workbench.skill-authoring.more"))}</summary>${field(errors, "argument_hint", readText("workbench.skill-authoring.hint"), readText("workbench.skill-authoring.hint-hint"), control(fields, errors, "argument_hint", 0, disabled))}</details>`;
}

/** In a Skill's detail: change or delete one's own, or start a copy of any other. */
export function ownership(key: string, mine: boolean): string {
  return mine ? `<div class="au-own">${button(readText("workbench.skill-authoring.edit"), { icon: "edit", attrs: act("skill-edit", key) })}${button(readText("common.control.delete"), { variant: "ghost", icon: "trash", attrs: act("skill-delete", key) })}</div>`
    : `<div class="au-readonly"><span>${esc(readText("workbench.skill-authoring.read-only"))}</span>${button(readText("workbench.skill-authoring.copy-mine"), { icon: "copy", attrs: act("skill-copy", key) })}</div>`;
}
