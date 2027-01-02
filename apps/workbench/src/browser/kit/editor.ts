import type { UiRequest, UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { skillPlaceholders } from "@molis-ai/molis-work-contracts/services/skill-placeholders";
import type {
  SkillAuthoredFields,
  SkillAuthoredSaveRequest,
  SkillAuthoredSaveResult,
  SkillAuthoredSource,
  SkillCase,
  SkillCaseFields,
  SkillCatalogEntry,
  SkillFieldsProposal,
  SkillScope,
  SkillSourceFields,
  SkillSourceRef,
  SkillTrial,
  SkillTrialCell,
  SkillTrialConsumer,
  SkillWorkshopFields,
} from "@molis-ai/molis-work-contracts/services/skills";
import {
  renderAskRow,
  renderPlaceholderList,
  renderReplayGrid,
  renderSaveBar,
  renderTextCount,
  type ReplayCell,
} from "@molis-ai/molis-work-design-system/capability-pack";
import { renderTabs, renderToggleGroup } from "@molis-ai/molis-work-design-system/navigation";
import { compareChange, renderDiff } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { icon, renderAlert, renderBadge, renderCheckbox, renderSpinner, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import { act, bothWord, button, DIFF_WORDS, esc, readText, sceneWord, skillScenes } from "./common.js";

// Editing and authoring a Skill on the 「能力包」 page (decision 70: saving takes effect, only the latest is kept; 定样
// docs/design/skill-improvement scheme B): requests, workshop state, placeholder slot tracking, and form/comparison markup.

const page = globalThis as typeof globalThis & { molisWorkRequest: UiRequest };
const settingsPath = (project: string, path: string) => (project ? `/projects/${encodeURIComponent(project)}` : "") + `/api/skills/${path}`;
const writingPath = (project: string, path: string) => `/projects/${encodeURIComponent(project || "personal")}/api/plugin-trust/skills/authored/${path}`;
const call = <T>(project: string, path: string, body: object) => page.molisWorkRequest<T>(settingsPath(project, path), {
  body, readOnly: path === "source" || path === "cases/list" || path === "sources/read",
});

export const readSource = (project: string, skill: SkillCatalogEntry) => call<SkillAuthoredSource>(project, "source", { ref: skill.ref });
/** A Skill's state is kept per place it is used in: `scope` is that place (by default the layer of the open settings page). */
export const setState = (project: string, skill: SkillCatalogEntry, state: SkillCatalogEntry["state"], scope: SkillCatalogEntry["pack"]["scope"] = project ? "project" : "home") =>
  call<SkillCatalogEntry>(project, "set", { scope, install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, state });
export const removeSkill = (project: string, skill: SkillCatalogEntry) =>
  page.molisWorkRequest<{ remaining: number }>(writingPath(project, "remove"), { body: { scope: skill.pack.scope, skill_id: skill.ref.skill_id } });
/** One sentence into a form's fields: the assistant's first draft, which the person edits from there. */
export const draftFromSentence = (project: string, intent: string) => page.molisWorkRequest<SkillFieldsProposal>(writingPath(project, "draft"), { body: { intent: intent.trim() } });

export const listCases = (project: string, scope: SkillScope, skillId: string) => call<{ cases: SkillCase[] }>(project, "cases/list", { scope, skill_id: skillId }).then(result => result.cases);
export const putCase = (project: string, scope: SkillScope, skillId: string, fields: SkillCaseFields, caseId?: string) =>
  call<SkillCase>(project, "cases/put", { scope, skill_id: skillId, ...fields, ...(caseId ? { case_id: caseId } : {}) });
export const removeCase = (project: string, scope: SkillScope, skillId: string, caseId: string) => call<{ case_id: string }>(project, "cases/remove", { scope, skill_id: skillId, case_id: caseId });

/** Don't send a saved body back through the small settings request when the editor has
 * not touched it. A digest lets the Host detect an intervening save without ever clipping the text. */
async function workshopFields(w: Workshop): Promise<SkillWorkshopFields> {
  const fields = sentFields(w.fields);
  if (!w.skill_id || w.live?.body !== fields.body) return fields;
  const skill_id = w.skill_id;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fields.body));
  const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return { ...fields, body: { skill_id, sha256 } };
}
/** A save can succeed before saving the cases fails. The next replay then includes the saved Skill even without a local snapshot. */
const trialBaseline = (w: Workshop) => w.skill_id ? { skill_id: w.skill_id } : w.kind === "copy" && w.source ? { source: w.source } : undefined;
export async function runTrial(project: string, w: Workshop, known: SkillCaseFields) {
  const baseline = trialBaseline(w);
  const result = await call<SkillTrial>(project, "trial", { scope: w.scope, ...baseline, fields: await workshopFields(w), case: known });
  return { result, fromSource: Boolean(baseline?.source) };
}
export const revise = async (project: string, w: Workshop, instruction: string) =>
  call<SkillFieldsProposal>(project, "revise", { scope: w.scope, fields: await workshopFields(w), instruction });
export const readSourceFields = (project: string, scope: SkillScope, of: { ref: SkillRef } | { skill_id: string }) => call<SkillSourceFields>(project, "sources/read", { scope, ...of });
/** Saving signs and installs the person's own package, so it is the install service's (as removing a Skill is). */
export const saveSkill = (project: string, input: SkillAuthoredSaveRequest, key?: string) =>
  page.molisWorkRequest<SkillAuthoredSaveResult>(writingPath(project, "save"), { body: input, key });

export type Fields = Required<Omit<SkillAuthoredFields, "applies_to">> & Pick<SkillAuthoredFields, "applies_to">;
export const blank = (): Fields => ({ name: "", description: "", when_not_to_use: "", argument_hint: "", applies_to: "assistant", body: "" });
export const fieldsOf = (fields: SkillAuthoredFields): Fields => ({ name: fields.name, description: fields.description, applies_to: fields.applies_to, body: fields.body,
  when_not_to_use: fields.when_not_to_use ?? "", argument_hint: fields.argument_hint ?? "" });
/** A Skill's writable fields alone, to start the form from what was read, or to put a deleted one back. */
export const fieldsOfSource = (source: SkillAuthoredSource): SkillAuthoredFields => ({ name: source.name, description: source.description, applies_to: source.applies_to, body: source.body,
  ...(source.when_not_to_use ? { when_not_to_use: source.when_not_to_use } : {}), ...(source.argument_hint ? { argument_hint: source.argument_hint } : {}) });
/** What is sent: the optional fields only when written. */
export const sentFields = (fields: Fields): SkillAuthoredFields => ({ name: fields.name, description: fields.description, applies_to: fields.applies_to, body: fields.body,
  ...(fields.when_not_to_use.trim() ? { when_not_to_use: fields.when_not_to_use } : {}), ...(fields.argument_hint.trim() ? { argument_hint: fields.argument_hint } : {}) });
const sameFields = (left: Fields, right: Fields) => JSON.stringify(sentFields(left)) === JSON.stringify(sentFields(right));

export const failureOf = (cause: unknown) => cause as UiRequestFailure;
export interface KitFailure { cause: unknown; title?: string }
export const fieldOf = (cause: unknown) => ((failureOf(cause).body as { details?: { field?: string } } | null)?.details?.field ?? "");

/** A new Skill before its form: the one sentence, and where it will live. */
export interface Asking { scope: SkillScope; intent: string; busy?: boolean; failure?: KitFailure }

export type Side = "try" | "compare";
export type Tab = "edit" | Side;
export type CaseForm = SkillCaseFields & { case_id?: string };
/** A known answer on the page: a saved Skill's, or one written for a Skill not saved yet (`local`), kept with it once it is saved. */
export type CaseRow = SkillCase & { local?: true };

/** The open form as the page holds it: what it edits, what is typed, what it is compared with, and where the person is in it. */
export interface Workshop {
  scope: SkillScope;
  kind: "new" | "own" | "copy";
  skill_id?: string;
  live?: SkillAuthoredFields;
  source?: SkillSourceRef;
  opened: Fields;
  fields: Fields;
  replacements: Record<string, string>;
  placeholderBase?: Partial<Record<WordingKey, PlaceholderSegment[]>>;
  name: string;
  tab: Tab;
  side: Side;
  compare: "how" | "out";
  out?: { consumer: SkillTrialConsumer; side: "live" | "editing" };
  ask: string;
  asking?: boolean;
  askFailure?: KitFailure;
  askAnswer?: { text: string; truncated: boolean };
  fieldsTruncated?: boolean;
  changed?: number;
  cases: CaseRow[];
  trial?: { case_id: string; result: SkillTrial; fromSource: boolean; fields: string };
  running?: string;
  runFailure?: KitFailure & { case_id: string };
  caseForm?: CaseForm;
  unfinishedCase?: boolean;
  savingCase?: boolean;
  caseErrors: Partial<Record<keyof SkillCaseFields, string | KitFailure>>;
  saving?: boolean;
  saveFailure?: KitFailure & { cases?: true };
  errors: Partial<Record<keyof SkillAuthoredFields, string | KitFailure>>;
  turnOffSource?: boolean;
}

export function workshopOf(open: { scope: SkillScope; kind: Workshop["kind"]; fields: SkillAuthoredFields; truncated?: boolean; name: string; skill_id?: string; live?: SkillAuthoredFields;
  source?: SkillSourceRef; replacements?: Record<string, string>; cases?: SkillCase[] }, here: boolean): Workshop {
  const fields = fieldsOf(open.fields);
  return { scope: open.scope, kind: open.kind, ...(open.skill_id ? { skill_id: open.skill_id } : {}), ...(open.live ? { live: open.live } : {}), ...(open.source ? { source: open.source } : {}),
    opened: { ...fields }, fields, fieldsTruncated: open.truncated, replacements: { ...open.replacements }, name: open.name, tab: "edit", side: "try", compare: "how", ask: "", cases: open.cases ?? [],
    caseErrors: {}, errors: {}, ...open.kind === "copy" && here ? { turnOffSource: true } : {} };
}

/** Typed since the form was opened: what a save would change. A new Skill or a copy is new until it is saved. */
export const unsaved = (w: Workshop) => w.kind !== "own" || !sameFields(w.opened, w.fields) || Boolean(w.source);
/** The latest try is of the form as it is now. */
export const triedNow = (w: Workshop) => Boolean(w.trial && w.trial.fields === JSON.stringify(sentFields(w.fields)));
/** The entries the Skill is tried in, as it applies now. */
export const consumersOf = (fields: Fields, scope?: SkillScope): SkillTrialConsumer[] => fields.applies_to === "both" ? ["assistant", ...skillScenes(scope).map(row => row.scene)] : [fields.applies_to];
/** Estimate before dispatch. If every generation fails there is no comparison. The model service can also retry. */
export const replayCalls = (w: Workshop) => consumersOf(w.fields, w.scope).length * (trialBaseline(w) ? 2 : 1) + 1;

/** The placeholders a copy of a general Skill still has, and those it has replaced. */
export function placeholdersOf(w: Workshop): string[] {
  if (w.kind !== "copy" && !Object.keys(w.replacements).length) return [];
  const original = w.live;
  const textOfKey = (key: WordingKey) => w.placeholderBase?.[key] ? templateOf(w.placeholderBase[key]!) : w.fields[key];
  const found = skillPlaceholders([original?.description ?? "", original?.when_not_to_use ?? "", original?.body ?? "", textOfKey("description"), textOfKey("when_not_to_use"), textOfKey("body")].join("\n"));
  return [...new Set([...Object.keys(w.replacements), ...found])];
}
const WORDING_KEYS = ["description", "when_not_to_use", "body"] as const;
export type WordingKey = (typeof WORDING_KEYS)[number];
export interface PlaceholderSegment { text: string; placeholder?: string }

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const templateOf = (segments: readonly PlaceholderSegment[]) => segments.map(seg => seg.placeholder ?? seg.text).join("");
const renderedOf = (segments: readonly PlaceholderSegment[]) => segments.map(seg => seg.text).join("");

function compactSegments(segments: readonly PlaceholderSegment[]): PlaceholderSegment[] {
  const out: PlaceholderSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = out.at(-1);
    if (!seg.placeholder && prev && !prev.placeholder) prev.text += seg.text;
    else out.push({ ...seg });
  }
  return out;
}

function tokenizeTemplate(template: string, placeholders: readonly string[], replacements: Readonly<Record<string, string>>): PlaceholderSegment[] {
  if (!template) return [];
  const unique = [...new Set(placeholders.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!unique.length) return [{ text: template }];
  const pattern = new RegExp(unique.map(escapeRegExp).join("|"), "gu");
  const out: PlaceholderSegment[] = [];
  let last = 0;
  for (const match of template.matchAll(pattern)) {
    const index = match.index!;
    if (index > last) out.push({ text: template.slice(last, index) });
    const ph = match[0];
    out.push({ text: replacements[ph] || ph, placeholder: ph });
    last = index + ph.length;
  }
  if (last < template.length) out.push({ text: template.slice(last) });
  return out;
}

function reconstructInverse(text: string, placeholders: readonly string[], replacements: Readonly<Record<string, string>>): PlaceholderSegment[] {
  if (!text) return [];
  const tokenToPlaceholders = new Map<string, string[]>();
  const add = (token: string, ph: string) => {
    if (!token) return;
    const list = tokenToPlaceholders.get(token);
    if (list) {
      if (!list.includes(ph)) list.push(ph);
    } else {
      tokenToPlaceholders.set(token, [ph]);
    }
  };
  // Unreplaced placeholders keep their own slot first so a shorter replacement (e.g. "工具") never slices inside "~~项目管理工具".
  for (const ph of placeholders) if (!replacements[ph]) add(ph, ph);
  for (const [ph, own] of Object.entries(replacements)) if (own) add(own, ph);
  if (!tokenToPlaceholders.size) return [{ text }];
  const pattern = new RegExp([...tokenToPlaceholders.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join("|"), "gu");
  const seen = new Map<string, number>();
  const out: PlaceholderSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index!;
    if (index > last) out.push({ text: text.slice(last, index) });
    const found = match[0];
    const candidates = tokenToPlaceholders.get(found)!;
    const occurrence = seen.get(found) ?? 0;
    seen.set(found, occurrence + 1);
    out.push({ text: found, placeholder: candidates[Math.min(occurrence, candidates.length - 1)]! });
    last = index + found.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

function projectEdit(segments: readonly PlaceholderSegment[], next: string): PlaceholderSegment[] {
  const prev = renderedOf(segments);
  if (next === prev) return segments.map(seg => ({ ...seg }));
  const minLen = Math.min(prev.length, next.length);
  let prefix = 0;
  while (prefix < minLen && prev.charCodeAt(prefix) === next.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (suffix < minLen - prefix && prev.charCodeAt(prev.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)) suffix++;
  let delStart = prefix;
  let delEnd = prev.length - suffix;
  let inserted = next.slice(prefix, next.length - suffix);
  // Shift a pure insertion/deletion that landed inside a placeholder span due to greedy prefix matching back to its boundary when valid.
  if (delStart === delEnd || inserted.length === 0) {
    let pos = 0;
    for (const seg of segments) {
      const start = pos, end = pos + seg.text.length;
      pos = end;
      if (!seg.placeholder) continue;
      if (delStart === delEnd && start < delStart && delStart < end) {
        if (next.slice(start + inserted.length, end + inserted.length) === seg.text) {
          delStart = start;
          delEnd = start;
          inserted = next.slice(start, start + inserted.length);
          break;
        }
      } else if (inserted.length === 0 && start <= delStart && delStart < end && delEnd <= end) {
        const removed = delEnd - delStart;
        if (start >= removed && prev.slice(0, start - removed) + prev.slice(start) === next) {
          delStart = start - removed;
          delEnd = start;
          break;
        }
      }
    }
  }
  const out: PlaceholderSegment[] = [];
  let pos = 0;
  let emitted = false;
  const emitInserted = () => {
    if (emitted) return;
    emitted = true;
    if (inserted) out.push({ text: inserted });
  };
  for (const seg of segments) {
    const start = pos, end = pos + seg.text.length;
    pos = end;
    if (end <= delStart) {
      out.push({ ...seg });
      continue;
    }
    if (start >= delEnd) {
      emitInserted();
      out.push({ ...seg });
      continue;
    }
    const left = seg.text.slice(0, Math.max(0, delStart - start));
    const right = seg.text.slice(Math.min(seg.text.length, delEnd - start));
    if (left) out.push({ text: left });
    emitInserted();
    if (right) out.push({ text: right });
  }
  emitInserted();
  return compactSegments(out);
}

function reconstructFromOrigin(
  origin: string | undefined,
  current: string,
  placeholders: readonly string[],
  replacements: Readonly<Record<string, string>>,
): PlaceholderSegment[] {
  if (!current) return [];
  if (!origin) return reconstructInverse(current, placeholders, replacements);
  const origSegs = tokenizeTemplate(origin, placeholders, replacements);
  if (!origSegs.some(seg => seg.placeholder)) return reconstructInverse(current, placeholders, replacements);
  if (renderedOf(origSegs) === current) return origSegs;
  const origLines = origin.split("\n").map(line => {
    const segs = tokenizeTemplate(line, placeholders, replacements);
    return { segs, rendered: renderedOf(segs), hasSlot: segs.some(seg => seg.placeholder) };
  });
  const curLines = current.split("\n");
  const out: PlaceholderSegment[] = [];
  let cursor = 0;
  for (let i = 0; i < curLines.length; i++) {
    if (i > 0) out.push({ text: "\n" });
    const line = curLines[i]!;
    let matched: PlaceholderSegment[] | undefined;
    for (let j = cursor; j < origLines.length; j++) {
      if (origLines[j]!.rendered === line) {
        matched = origLines[j]!.segs.map(seg => ({ ...seg }));
        cursor = j + 1;
        break;
      }
    }
    if (!matched) {
      for (let j = cursor; j < origLines.length; j++) {
        if (!origLines[j]!.hasSlot) continue;
        const projected = projectEdit(origLines[j]!.segs, line);
        if (projected.some(seg => seg.placeholder)) {
          matched = projected;
          cursor = j + 1;
          break;
        }
      }
    }
    out.push(...(matched ?? reconstructInverse(line, placeholders, replacements)));
  }
  return compactSegments(out);
}

function renderSegments(segments: readonly PlaceholderSegment[], placeholders: readonly string[], replacements: Readonly<Record<string, string>>): PlaceholderSegment[] {
  const out: PlaceholderSegment[] = [];
  for (const seg of segments) {
    if (seg.placeholder) {
      out.push({ text: replacements[seg.placeholder] || seg.placeholder, placeholder: seg.placeholder });
    } else {
      out.push(...tokenizeTemplate(seg.text, placeholders, replacements));
    }
  }
  return compactSegments(out);
}

/** Keeps tracked placeholder slots aligned when the person edits a wording field directly. */
export function syncPlaceholderField(w: Workshop, key: WordingKey, nextValue: string): void {
  const current = w.placeholderBase?.[key];
  if (current) {
    w.placeholderBase![key] = projectEdit(current, nextValue);
    return;
  }
  if (Object.keys(w.replacements).length) {
    const base = w.placeholderBase ??= {};
    const initial = reconstructFromOrigin(w.live?.[key], w.fields[key], placeholdersOf(w), w.replacements);
    base[key] = projectEdit(initial, nextValue);
  }
}

/** Every replaced placeholder written out in the fields: renders from tracked placeholder segments so keystroke-by-keystroke typing, duplicate values, and literal collisions never drop slots or rewrite unrelated text. */
export function applyReplacements(w: Workshop, placeholder: string, value: string): void {
  const base = w.placeholderBase ??= {};
  const allPlaceholders = placeholdersOf(w);
  for (const key of WORDING_KEYS) {
    if (!base[key]) {
      base[key] = reconstructFromOrigin(w.live?.[key], w.fields[key], allPlaceholders, w.replacements);
    } else if (renderedOf(base[key]!) !== w.fields[key]) {
      base[key] = projectEdit(base[key]!, w.fields[key]);
    }
  }
  const trimmed = value.trim();
  if (trimmed) w.replacements[placeholder] = trimmed;
  else delete w.replacements[placeholder];
  const nextPlaceholders = placeholdersOf(w);
  for (const key of WORDING_KEYS) {
    const rendered = renderSegments(base[key]!, nextPlaceholders, w.replacements);
    base[key] = rendered;
    w.fields[key] = renderedOf(rendered);
  }
}

type Field = keyof SkillAuthoredFields;
const lineCount = (text: string) => text ? text.split("\n").length : 0;

/** What the form itself can tell before saving (same-name Skills are allowed, identified by unique UUID). */
export function check(fields: Fields): Partial<Record<Field, string>> {
  const { name, description, body } = fields, errors: Partial<Record<Field, string>> = {};
  if (!name.trim()) errors.name = readText("workbench.skill-authoring.error-name");
  if (!description.trim()) errors.description = readText("workbench.skill-authoring.error-description");
  if (!body.trim()) errors.body = readText("workbench.skill-authoring.error-body");
  return errors;
}

export const countOf = (body: string) => readText("workbench.skill-authoring.count", { l: lineCount(body), c: [...body].length });

/** The sentence before a new Skill's form: the assistant drafts from it, or the person writes it themself. */
export function askingMarkup(a: Asking, inProject: boolean): string {
  const failed = a.failure ? renderAlert({ title: readText("workbench.skill-authoring.draft-failed"), tone: "danger", role: "alert", className: "au-failure", attrs: { tabindex: -1 } }) : "";
  const scope = inProject ? toggles(readText("workbench.skill-authoring.where"), "scope", a.scope, [["project", readText("workbench.skill-authoring.scope-project")], ["home", readText("workbench.skill-authoring.scope-home")]], Boolean(a.busy)) : "";
  return `<div class="au-ask" data-au><h3 tabindex="-1" id="au-title">${esc(readText("workbench.skill-authoring.ask-title"))}</h3><p class="kit-note">${esc(readText("workbench.skill-authoring.ask-about"))}</p>${failed}
    <textarea class="mw-textarea" data-slot="textarea" rows="4" data-au-field="intent" aria-labelledby="au-title" placeholder="${esc(readText("workbench.skill-authoring.ask-placeholder"))}"${a.busy ? " disabled" : ""}>${esc(a.intent)}</textarea>
    ${a.busy ? `<p class="au-drafting" role="status">${renderSpinner()}<span>${esc(readText("workbench.skill-authoring.drafting"))}</span></p>` : ""}${scope}
    <div class="au-actions">${button(readText("workbench.skill-authoring.draft"), { variant: "primary", icon: "sparkles", attrs: act("au-draft"), disabled: a.busy || !a.intent.trim() })}${button(readText("workbench.skill-authoring.write-myself"), { attrs: act("au-self"), disabled: a.busy })}${
      button(readText("common.control.cancel"), { variant: "ghost", attrs: act("au-drop"), disabled: a.busy })}</div></div>`;
}

function field(errors: Partial<Record<Field, string | KitFailure>>, name: Field, label: string, hint: string, controlHtml: string): string {
  const error = errors[name];
  return `<div class="mw-field au-field"><label class="mw-field__label" for="au-${name}">${esc(label)}</label>${controlHtml}<small class="mw-field__hint" id="au-${name}-hint">${esc(hint)}</small>${
    error ? `<p class="mw-field__error" id="au-${name}-error" data-au-error="${name}">${typeof error === "string" ? esc(error) : ""}</p>` : ""}</div>`;
}
const control = (fields: Fields, errors: Partial<Record<Field, string | KitFailure>>, name: Exclude<Field, "applies_to">, rows: number, disabled: boolean) => {
  const common = `id="au-${name}" data-au-field="${name}" aria-describedby="au-${name}-hint${errors[name] ? ` au-${name}-error" aria-invalid="true` : ""}"${disabled ? " disabled" : ""}`;
  return rows ? `<textarea class="mw-textarea${name === "body" ? " au-body" : ""}" data-slot="textarea" rows="${rows}" ${common}>${esc(fields[name])}</textarea>`
    : `<input class="mw-input" data-slot="input" type="text" autocomplete="off" value="${esc(fields[name])}" ${common}>`;
};
const toggles = (label: string, name: "applies" | "scope", current: string, items: ReadonlyArray<readonly [string, string]>, disabled: boolean, error?: string | KitFailure) =>
  `<div class="au-field"><span class="mw-field__label">${esc(label)}</span>${renderToggleGroup({
    label, items: items.map(([value, word]) => ({ value, label: word, current: value === current, attrs: { ...act(`au-${name}`, value), disabled } })),
  })}${error ? `<p class="mw-field__error" id="au-${name}-error" data-au-error="${name === "applies" ? "applies_to" : name}">${typeof error === "string" ? esc(error) : ""}</p>` : ""}</div>`;

/** The form: the same fields a Skill has, with the body's count. */
export function fieldsMarkup(fields: Fields, errors: Partial<Record<Field, string | KitFailure>>, disabled: boolean, scope?: SkillScope): string {
  const count = countOf(fields.body);
  return `${field(errors, "name", readText("workbench.skill-authoring.name"), readText("workbench.skill-authoring.name-hint"), control(fields, errors, "name", 0, disabled))}
    ${field(errors, "description", readText("workbench.skill-authoring.when"), readText("workbench.skill-authoring.when-hint"), control(fields, errors, "description", 3, disabled))}
    ${field(errors, "when_not_to_use", readText("workbench.skill-authoring.when-not"), readText("workbench.skill-authoring.when-not-hint"), control(fields, errors, "when_not_to_use", 2, disabled))}
    ${toggles(readText("workbench.skill-authoring.for"), "applies", fields.applies_to, [["assistant", sceneWord("assistant")], ...skillScenes(scope).map(row => [row.scene, row.name] as [string, string]), ["both", bothWord(scope)]], disabled, errors.applies_to)}
    <div class="mw-field au-field"><label class="mw-field__label" for="au-body">${esc(readText("workbench.skill-authoring.body"))}</label>${control(fields, errors, "body", 16, disabled)}${
      renderTextCount({ hint: readText("workbench.skill-authoring.body-hint"), hintId: "au-body-hint", count, attrs: { "data-au-count": true } })}${errors.body ? `<p class="mw-field__error" id="au-body-error" data-au-error="body">${typeof errors.body === "string" ? esc(errors.body) : ""}</p>` : ""}</div>
    <details class="au-more"${fields.argument_hint || errors.argument_hint ? " open" : ""}><summary>${esc(readText("workbench.skill-authoring.more"))}</summary>${field(errors, "argument_hint", readText("workbench.skill-authoring.hint"), readText("workbench.skill-authoring.hint-hint"), control(fields, errors, "argument_hint", 0, disabled))}</details>`;
}

/** In a Skill's detail: change or delete one's own, or start a copy of any other. */
export function ownership(key: string, mine: boolean): string {
  return mine ? `<div class="au-own">${button(readText("workbench.skill-authoring.edit"), { icon: "edit", attrs: act("skill-edit", key) })}${button(readText("common.control.delete"), { variant: "ghost", icon: "trash", attrs: act("skill-delete", key) })}</div>`
    : `<div class="au-readonly"><span class="skill-sr">${esc(readText("workbench.skill-authoring.read-only"))}</span>${button(readText("workbench.skill-authoring.copy-mine"), { icon: "copy", attrs: { ...act("skill-copy", key), title: readText("workbench.skill-authoring.read-only") } })}</div>`;
}

const COMPARE_WORD = { how: "workbench.skill-improve.compare-how", out: "workbench.skill-improve.compare-out" } as const;
const TAB_WORD = { compare: "workbench.skill-improve.tab-compare", edit: "workbench.skill-improve.tab-edit", try: "workbench.skill-improve.tab-try" } as const;
const CASE_WORD = {
  title: "workbench.skill-improve.case-title",
  task: "workbench.skill-improve.case-task",
  expected: "workbench.skill-improve.case-expected",
  material: "workbench.skill-improve.case-material",
} as const;
const SIDE = { workspace_id: "skill", workspace_name: "", path: "SKILL.md", source_plugin_id: "", content_version: 0 };

/** Two texts compared line by line with the platform's comparison. */
export const diffOf = (before: string, after: string) => `<div class="sk-diff">${renderDiff({ view: compareChange(null, { before: SIDE, after: SIDE }, { before, after }), sides: false, fold_context: 3, labels: DIFF_WORDS,
  primitives: { escape: esc, icon: name => icon(name as Parameters<typeof icon>[0]), text: readText } })}</div>`;
/** A Skill's fields as one text, so a comparison shows every field that changed, the body last. */
export const textOf = (fields: Pick<Fields, "name" | "description" | "body" | "applies_to"> & { when_not_to_use?: string; argument_hint?: string }) =>
  [fields.name, fields.description, fields.when_not_to_use ?? "", fields.applies_to, fields.argument_hint ?? "", "", fields.body].join("\n");

const sideWord = (w: Workshop, side: SkillTrialCell["side"]) => readText(side === "editing" ? "workbench.skill-improve.col-editing" : w.trial?.fromSource ? "workbench.skill-improve.col-source" : "workbench.skill-improve.col-live");

function workshopHead(w: Workshop): string {
  const title = w.kind === "new" ? (w.fields.name.trim() || readText("workbench.skill-improve.title-new")) : readText(w.kind === "copy" ? "workbench.skill-improve.title-copy" : "workbench.skill-improve.title-own", { n: w.name });
  const live = w.kind === "new" ? readText("workbench.skill-improve.live-new") : w.kind === "copy" ? readText("workbench.skill-improve.live-copy", { n: w.name }) : readText("workbench.skill-improve.live-own");
  return `<header class="sk-work__head">${button(readText("workbench.kit.all-kits"), { variant: "ghost", icon: "chevron-left", attrs: act("sk-close") })}
    <div class="sk-work__title"><h3 tabindex="-1" id="sk-title">${esc(title)}</h3></div>
    <p class="sk-work__live">${icon("shield")}<span>${esc(live)}</span></p></header>`;
}

function askRow(w: Workshop): string {
  const after = w.changed !== undefined ? renderBadge({ label: readText("workbench.skill-improve.ask-changed", { n: w.changed }), tone: "info" }) + button(readText("workbench.skill-improve.see-change"), { variant: "link", attrs: act("sk-side", "compare") }) : "";
  const failed = w.askFailure ? renderAlert({ title: readText("workbench.skill-improve.ask-failed"), className: "sk-ask-failure", tone: "danger", role: "alert" })
    : w.askAnswer ? renderAlert({ title: readText(w.askAnswer.truncated ? "workbench.skill-improve.revision-truncated" : "workbench.skill-improve.ask-answer-as-is"), body: w.askAnswer.text,
      tone: w.askAnswer.truncated ? "warning" : "info", className: "sk-ask-answer" }) : "";
  return renderAskRow({ id: "sk-ask", label: readText("workbench.skill-improve.ask-label"), placeholder: readText("workbench.skill-improve.ask-placeholder"), value: w.ask, go: button(readText("workbench.skill-improve.ask-go"), { type: "submit", disabled: w.saving }),
    ...(w.asking ? { busy: renderStatusMark({ label: readText("workbench.skill-improve.ask-busy"), tone: "progress", state: "running" }) } : {}), ...(after ? { after } : {}),
    attrs: { "data-sk-ask": true }, inputAttrs: { "data-sk-ask-input": true, readonly: w.saving } }) + failed;
}

function placeholders(w: Workshop, disabled: boolean): string {
  const found = placeholdersOf(w), source = w.kind === "copy" && w.turnOffSource !== undefined ? w.source : undefined;
  const turnOff = source && renderCheckbox({ label: readText("workbench.skill-improve.turn-off-source-named", { n: source.name }), checked: w.turnOffSource, disabled, attrs: { "data-sk-turn-off": true } });
  if (!found.length) return turnOff ? `<div class="sk-turn-off">${turnOff}</div>` : "";
  const left = found.filter(placeholder => !w.replacements[placeholder]).length;
  return renderPlaceholderList({ id: "sk-ph", title: readText("workbench.skill-improve.placeholders-title"), lead: readText("workbench.skill-improve.placeholders-lead"),
    ...(left ? { badge: renderBadge({ label: readText("workbench.skill-improve.placeholders-left", { n: left }), tone: "neutral" }) } : {}),
    rows: found.map(placeholder => ({ placeholder, label: readText("workbench.skill-improve.placeholder-name", { p: placeholder }), value: w.replacements[placeholder] ?? "", hint: readText("workbench.skill-improve.placeholder-hint"), attrs: { "data-sk-placeholder": placeholder, disabled } })),
    after: turnOff });
}

function verdictMark(cell: SkillTrialCell | undefined): string {
  if (!cell) return renderStatusMark({ label: readText("workbench.skill-improve.verdict-none"), tone: "quiet", state: "idle" });
  if (cell.failed) return renderStatusMark({ label: readText("workbench.skill-improve.verdict-failed"), tone: "attention", icon: "alert" });
  if (cell.verdict === "match") return renderStatusMark({ label: readText("workbench.skill-improve.verdict-match"), tone: "done", state: "done" });
  if (cell.verdict === "differs") return renderStatusMark({ label: readText("workbench.skill-improve.verdict-differs", { n: Math.max(1, cell.differences.length) }), tone: "attention", state: "verify" });
  return renderStatusMark({ label: readText("workbench.skill-improve.verdict-unknown"), tone: "quiet", icon: "question" });
}

function replayGrid(w: Workshop): string {
  const tried = w.trial;
  if (!tried) return "";
  const cells = tried.result.cells, sides = [...(cells.some(cell => cell.side === "live") ? ["live" as const] : []), "editing" as const];
  const consumers = [...new Set(cells.map(cell => cell.consumer))];
  const known = w.cases.find(item => item.case_id === tried.case_id);
  const stale = triedNow(w) ? "" : `<p class="sk-note">${icon("refresh")}<span>${esc(readText("workbench.skill-improve.replay-stale"))}</span></p>`;
  const failedNote = cells.some(cell => cell.failed) ? `<p class="sk-note">${icon("info")}<span>${esc(readText("workbench.skill-improve.cell-failed-note"))}</span></p>` : "";
  const judgeAnswer = tried.result.judge_answer === undefined ? "" : renderAlert({
    title: readText(tried.result.judge_truncated ? "workbench.skill-improve.judge-truncated" : "workbench.skill-improve.verdict-unknown"), body: tried.result.judge_answer,
    tone: tried.result.judge_truncated ? "warning" : "info", className: "sk-ask-answer" });
  const rows = consumers.map(consumer => ({ entry: sceneWord(consumer), icon: consumer === "assistant" ? "message" as const : "package" as const, cells: sides.map((side): ReplayCell => {
    const cell = cells.find(item => item.consumer === consumer && item.side === side);
    return { column: sideWord(w, side), verdict: cell?.verdict ?? "none", mark: verdictMark(cell)
      + (cell?.truncated ? renderBadge({ label: readText("workbench.skill-improve.answer-truncated"), tone: "warning" }) : ""), differences: cell?.differences ?? [],
      ...(cell && !cell.failed ? { action: button(readText("workbench.skill-improve.see-result"), { variant: "link", attrs: act("sk-out", `${consumer}:${side}`) }) } : {}) };
  }) }));
  return `<div class="sk-replay" data-sk-replay>${stale}${failedNote}${renderReplayGrid({ label: readText("workbench.skill-improve.replay-of", { c: known?.title ?? readText("workbench.skill-improve.replay-results") }), columns: sides.map(side => sideWord(w, side)), rows })}${judgeAnswer}</div>`;
}

function caseFormMarkup(w: Workshop): string {
  const form = w.caseForm!, errors = w.caseErrors;
  const row = (name: "title" | "task" | "material" | "expected", rows: number) => {
    const id = `sk-case-${name}`, error = errors[name];
    const common = `id="${id}" data-sk-case="${name}"${w.saving ? " disabled" : ""}${error ? ` aria-invalid="true" aria-describedby="${id}-error"` : ""}`;
    return `<div class="mw-field au-field"><label class="mw-field__label" for="${id}">${esc(readText(CASE_WORD[name]))}</label>${rows ? `<textarea class="mw-textarea" data-slot="textarea" rows="${rows}" ${common}>${esc(form[name] ?? "")}</textarea>`
      : `<input class="mw-input" data-slot="input" type="text" autocomplete="off" value="${esc(form[name] ?? "")}" ${common}>`}${error ? `<p class="mw-field__error" id="${id}-error">${typeof error === "string" ? esc(error) : ""}</p>` : ""}</div>`;
  };
  return `<form class="sk-case-form" data-sk-case-form>${row("title", 0)}${row("task", 3)}${row("material", 3)}${row("expected", 5)}
    <div class="au-actions">${button(readText("workbench.skill-improve.case-save"), { variant: "primary", type: "submit", disabled: w.savingCase || w.saving })}${button(readText("common.control.cancel"), { variant: "ghost", attrs: act("sk-case-cancel"), disabled: w.savingCase || w.saving })}</div></form>`;
}

function tryPanel(w: Workshop): string {
  const busy = Boolean(w.running || w.saving || w.savingCase);
  const cases = w.cases.map(known => {
    const tried = w.trial?.case_id === known.case_id;
    return `<li class="mw-item sk-case">${icon(tried ? "check" : "file")}<div class="sk-case__text"><strong>${esc(known.title)}</strong>${known.local ? `<small>${esc(readText("workbench.skill-improve.case-local"))}</small>` : ""}<small class="sk-case__task">${esc(known.task)}</small></div>
      <span class="mw-item__end">${w.running === known.case_id ? renderStatusMark({ label: readText("workbench.skill-improve.replaying"), tone: "progress", state: "running" })
        : button(readText(tried ? "workbench.skill-improve.replay-again" : "workbench.skill-improve.replay"), { variant: tried ? "ghost" : "primary", icon: "play", attrs: act("sk-run", known.case_id), disabled: busy })}${
        button(readText("workbench.skill-improve.case-edit"), { variant: "ghost", attrs: act("sk-case-edit", known.case_id), disabled: busy })}${button(readText("common.control.delete"), { variant: "ghost", attrs: act("sk-case-remove", known.case_id), disabled: busy })}</span></li>`;
  }).join("");
  const list = cases ? `<ul class="mw-items sk-cases">${cases}</ul>` : `<p class="kit-inline-empty">${esc(readText("workbench.skill-improve.cases-none"))}</p>`;
  const add = w.caseForm ? caseFormMarkup(w) : `<div class="au-actions">${button(readText("workbench.skill-improve.case-add"), { icon: "plus", attrs: act("sk-case-add"), disabled: busy })}</div>`;
  const failed = w.runFailure ? renderAlert({ title: readText("workbench.skill-improve.replay-failed"), tone: "warning", role: "alert", className: "sk-run-failure" }) : "";
  const cost = w.cases.length ? `<p class="sk-note">${icon("info")}<span>${esc(readText("workbench.skill-improve.replay-cost", { n: replayCalls(w) }))}</span></p>` : "";
  return `<div class="sk-try"><p class="sk-lead">${icon("shield")}<span>${esc(readText("workbench.skill-improve.try-lead"))}</span></p>
    ${cost}<section class="kit-sec"><h4>${esc(readText("workbench.skill-improve.cases"))}</h4>${list}${add}</section>${failed}${replayGrid(w)}</div>`;
}

function comparePanel(w: Workshop): string {
  const pick = renderToggleGroup({ viewSwitch: true, label: readText("workbench.skill-improve.compare-pick"), items: (["how", "out"] as const).map(value => (
    { value, label: readText(COMPARE_WORD[value]), current: w.compare === value, attrs: act("sk-compare", value) })) });
  if (w.compare === "out") {
    const tried = w.trial, chosen = w.out ?? { consumer: consumersOf(w.fields, w.scope)[0]!, side: "editing" as const };
    const cell = tried?.result.cells.find(item => item.consumer === chosen.consumer && item.side === chosen.side), known = tried && w.cases.find(item => item.case_id === tried.case_id);
    if (!cell || !known) return `<div class="sk-compare">${pick}<p class="sk-note">${icon("info")}<span>${esc(readText("workbench.skill-improve.compare-out-none"))}</span></p></div>`;
    if (cell.failed) return `<div class="sk-compare">${pick}<p class="sk-note">${icon("info")}<span>${esc(readText("workbench.skill-improve.cell-failed-note"))}</span></p></div>`;
    const warning = cell.truncated ? renderAlert({ title: readText("workbench.skill-improve.answer-truncated"), tone: "warning" }) : "";
    return `<div class="sk-compare">${pick}${warning}<p class="sk-what">${esc(readText("workbench.skill-improve.compare-out-what", { who: `${sideWord(w, chosen.side)} · ${sceneWord(chosen.consumer)}` }))}</p>${diffOf(cell.output, known.expected)}</div>`;
  }
  if (!w.live) return `<div class="sk-compare">${pick}<p class="sk-note">${icon("info")}<span>${esc(readText("workbench.skill-improve.compare-new"))}</span></p></div>`;
  return `<div class="sk-compare">${pick}<p class="sk-what">${esc(readText(w.kind === "copy" ? "workbench.skill-improve.compare-source-editing" : "workbench.skill-improve.compare-live-editing"))}</p>${
    diffOf(textOf({ ...w.live, when_not_to_use: w.live.when_not_to_use ?? "" }), textOf(w.fields))}</div>`;
}

/** The save bar: its state sentence is updated in place while typing (`statusOf`), the whole bar only when what it offers changes. */
export function statusOf(w: Workshop): { text: string; state?: "saving" } {
  if (w.saving) return { text: readText("workbench.skill-improve.saving"), state: "saving" };
  return { text: readText(unsaved(w) ? "workbench.skill-improve.unsaved" : "workbench.skill-improve.unchanged") };
}

/** The side column (trying and comparing), drawn again on its own when a try or a known answer changes. */
export function sideMarkup(w: Workshop): string {
  const side = renderTabs({ label: readText("workbench.skill-improve.side-label"), className: "sk-side-tabs", tabs: (["try", "compare"] as const).map(value => (
    { id: value, label: readText(TAB_WORD[value]), selected: w.side === value, attrs: { id: `sk-side-${value}`, ...act("sk-side", value) } })) });
  return `${side}<div class="sk-panel" role="tabpanel" aria-labelledby="sk-side-${w.side}">${w.side === "try" ? tryPanel(w) : comparePanel(w)}</div>`;
}

export function workshopMarkup(w: Workshop): string {
  const disabled = Boolean(w.asking || w.saving), busy = Boolean(w.saving || w.asking || w.running || w.savingCase), status = statusOf(w);
  const warning = w.fieldsTruncated ? renderAlert({ title: readText("workbench.skill-improve.answer-truncated"), tone: "warning" }) : "";
  const editorHtml = `<div class="sk-editor" data-au>${askRow(w)}${warning}${placeholders(w, disabled)}${fieldsMarkup(w.fields, w.errors, disabled, w.scope)}</div>`;
  const failed = w.saveFailure ? renderAlert({ title: w.saveFailure.title ?? readText("workbench.skill-improve.save-failed"), tone: "danger", role: "alert", className: "au-failure", attrs: { tabindex: -1 } }) : "";
  const unfinished = w.unfinishedCase ? `<p class="mw-field__error" data-sk-unfinished role="alert">${esc(readText("workbench.skill-improve.case-unfinished"))}</p>` : "";
  const bar = `<div class="sk-work__bar" data-sk-bar>${failed}${unfinished}${renderSaveBar({ primary: button(readText("workbench.skill-improve.save"), { variant: "primary", icon: "check", attrs: act("sk-save"), disabled: busy }),
    actions: button(readText("common.control.cancel"), { variant: "ghost", attrs: act("sk-close"), disabled: Boolean(w.saving) }), status: status.text, ...(status.state ? { state: status.state } : {}) })}</div>`;
  const narrow = renderTabs({ label: readText("workbench.skill-improve.work-label"), className: "sk-narrow-tabs", tabs: (["edit", "try", "compare"] as const).map(value => (
    { id: value, label: readText(TAB_WORD[value]), selected: w.tab === value, attrs: { id: `sk-tab-${value}`, ...act("sk-tab", value) } })) });
  return `<div class="sk-work" data-sk-work data-tab="${w.tab}">${workshopHead(w)}${narrow}<div class="sk-work__cols"><div class="sk-col sk-col--edit">${editorHtml}</div>
    <aside class="sk-col sk-col--side" data-sk-side aria-label="${esc(readText("workbench.skill-improve.side-label"))}">${sideMarkup(w)}</aside></div>${bar}</div>`;
}
