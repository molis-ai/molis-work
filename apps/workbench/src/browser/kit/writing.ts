import type { KitEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type {
  SkillAuthoredFields,
  SkillAuthoredSource,
  SkillCaseFields,
  SkillCatalogEntry,
  SkillScope,
} from "@molis-ai/molis-work-contracts/services/skills";
import { renderBadge, type AttrValue } from "@molis-ai/molis-work-plugin-sdk/ui";
import { act, readText, skillScenes, type Kit } from "./common.js";
import {
  applyReplacements,
  askingMarkup,
  blank,
  check,
  countOf,
  draftFromSentence,
  fieldOf,
  fieldsOf,
  fieldsOfSource,
  listCases,
  ownership,
  placeholdersOf,
  putCase,
  readSource,
  readSourceFields,
  removeCase,
  removeSkill,
  revise,
  runTrial,
  saveSkill,
  sentFields,
  setState,
  sideMarkup,
  statusOf,
  syncPlaceholderField,
  triedNow,
  workshopMarkup,
  workshopOf,
  type Fields,
  type KitFailure,
  type Workshop,
} from "./editor.js";
import type { View } from "./view.js";

// What the person does with a Skill on the 「能力包」 page (decision 70: saving takes effect): context, typing updates,
// assistant revisions, case trials, saving, and Skill actions (edit, copy, delete/restore).

export type WritingFocus = "au" | "au-error" | "au-failure" | "au-applies" | "au-scope" | "sk-title" | "sk-ask" | "sk-replay" | "sk-case" | "sk-side" | "sk-tab";
export type SkillEntry = Extract<KitEntry, { kind: "skill" }>;
export type FieldName = Exclude<keyof Fields, "applies_to">;

/** The settings shell owns the loaded page's address and the lifetime of its cached page. */
export interface KitSettingsPage {
  address(): URL;
  retain(lifetime: { dispose(): void; beforeReplace(): Promise<boolean> }): void;
}

export interface WritingPage {
  root: HTMLElement;
  project: string;
  view: View;
  kit(): Kit | undefined;
  load(): Promise<void>;
  draw(focus?: "detail" | WritingFocus): void;
  fail(cause: unknown, title?: string, retry?: () => void): void;
  say(text: string, tone?: "success" | "danger", next?: { label: string; attrs: Record<string, AttrValue> }): void;
  show(entry: KitEntry): void;
}

export interface WritingContext extends WritingPage {
  pageScope: SkillScope;
  isMine(skill: SkillCatalogEntry): boolean;
  skillOf(key?: string): SkillEntry | undefined;
  skills(): SkillEntry[];
  ownSkills(scope: SkillScope): SkillEntry[];
  showOwn(scope: SkillScope, skillId: string): SkillEntry | undefined;
  reload(): Promise<void>;
}

export function writingContext(page: WritingPage): WritingContext {
  const { root, project } = page;
  const isMine = (skill: SkillCatalogEntry) => skill.pack.authored_here === true;
  const skills = () => (page.kit()?.catalog.entries ?? []).flatMap(entry => entry.kind === "skill" ? [entry] : []);
  const ownSkills = (scope: SkillScope) => skills().filter(entry => isMine(entry.skill) && entry.skill.pack.scope === scope);
  return {
    root, project, view: page.view, kit: () => page.kit(), load: () => page.load(), draw: focus => page.draw(focus), say: page.say, fail: page.fail, show: entry => page.show(entry),
    pageScope: project ? "project" : "home",
    isMine, skills, ownSkills,
    skillOf: key => { const entry = key ? page.kit()?.byKey.get(key) : undefined; return entry?.kind === "skill" ? entry : undefined; },
    showOwn(scope, skillId) {
      const entry = ownSkills(scope).find(candidate => candidate.skill.ref.skill_id === skillId);
      if (entry) page.show(entry);
      return entry;
    },
    async reload() { await page.load(); },
  };
}

export type EditorTyping = ReturnType<typeof editorTyping>;

/** Opening the form and what typing in it does: the fields change on the page alone until the person saves. */
export function editorTyping(c: WritingContext) {
  const { root, view } = c;

  function opened(open: Parameters<typeof workshopOf>[0], side?: "compare"): void {
    const workshop = workshopOf(open, open.scope === c.pageScope);
    if (side) { workshop.side = side; workshop.tab = side; }
    const entry = open.skill_id ? c.ownSkills(open.scope).find(item => item.skill.ref.skill_id === open.skill_id) : undefined;
    if (entry && view.item !== entry.key) c.show(entry);
    view.asking = undefined; view.workshop = workshop; view.detail = true;
    c.draw("sk-title");
  }

  function redrawSide(w: Workshop): void {
    const side = root.querySelector<HTMLElement>("[data-sk-side]");
    if (!side || view.workshop !== w || side.contains(document.activeElement)) return;
    side.innerHTML = sideMarkup(w);
  }
  function noteTyped(w: Workshop): void {
    const status = root.querySelector<HTMLElement>("[data-sk-bar] [data-save-status]");
    if (status) status.textContent = statusOf(w).text;
    if (w.trial && !triedNow(w) !== Boolean(root.querySelector("[data-sk-replay] > .sk-note"))) redrawSide(w);
  }
  function updateBodyCount(w: Workshop): void {
    const shown = root.querySelector<HTMLElement>("[data-au-count] .mw-text-count__n");
    if (shown) shown.textContent = countOf(w.fields.body);
  }

  function typedField(w: Workshop, target: HTMLInputElement | HTMLTextAreaElement): void {
    const name = target.dataset.auField as FieldName;
    if (name === "description" || name === "when_not_to_use" || name === "body") syncPlaceholderField(w, name, target.value);
    w.fields[name] = target.value;
    if (w.errors[name]) {
      delete w.errors[name];
      target.removeAttribute("aria-invalid");
      root.querySelector(`[data-au-error="${name}"]`)?.remove();
    }
    if (name === "body") updateBodyCount(w);
    if (name === "name" && w.kind === "new") {
      const title = root.querySelector("#sk-title");
      if (title) title.textContent = w.fields.name.trim() || readText("workbench.skill-improve.title-new");
    }
    noteTyped(w);
  }

  function typedPlaceholder(w: Workshop, target: HTMLInputElement): void {
    applyReplacements(w, target.dataset.skPlaceholder!, target.value);
    for (const key of ["description", "when_not_to_use", "body"] as const) {
      const shown = root.querySelector<HTMLTextAreaElement>(`[data-au-field="${key}"]`);
      if (shown && shown.value !== w.fields[key]) shown.value = w.fields[key];
    }
    updateBodyCount(w);
    const left = placeholdersOf(w).filter(placeholder => !w.replacements[placeholder]).length;
    const title = root.querySelector<HTMLElement>(".mw-placeholders__title");
    const badge = title?.querySelector(".mw-badge");
    if (left && badge) badge.textContent = readText("workbench.skill-improve.placeholders-left", { n: left });
    else if (left && title) title.insertAdjacentHTML("beforeend", renderBadge({ label: readText("workbench.skill-improve.placeholders-left", { n: left }), tone: "neutral" }));
    else badge?.remove();
    noteTyped(w);
  }

  return { opened, typedField, typedPlaceholder };
}

const changedFields = (before: SkillAuthoredFields, after: SkillAuthoredFields) =>
  (["name", "description", "when_not_to_use", "argument_hint", "applies_to", "body"] as const).filter(key => (before[key] ?? "") !== (after[key] ?? "")).length;
const caseFieldsOf = (form: SkillCaseFields): SkillCaseFields => ({ title: form.title.trim(), task: form.task, expected: form.expected, ...(form.material?.trim() ? { material: form.material } : {}) });

async function saveWorkshop(c: WritingContext, w: Workshop): Promise<void> {
  const { project, view, draw, say } = c;
  if (w.saving || w.asking || w.savingCase) return;
  w.errors = check(w.fields);
  if (Object.keys(w.errors).length) { w.tab = "edit"; return draw("au-error"); }
  w.saving = true; w.saveFailure = undefined; draw();
  try {
    const result = await saveSkill(project, { scope: w.scope, ...(w.skill_id ? { skill_id: w.skill_id } : {}), fields: sentFields(w.fields),
      ...(w.source ? { lineage: { source: w.source, replacements: { ...w.replacements } } } : {}) });
    w.skill_id = result.skill_id;
    let casesFailed: KitFailure | undefined;
    for (const known of w.cases.filter(item => item.local)) {
      try {
        const saved = await putCase(project, w.scope, result.skill_id, { title: known.title, task: known.task, expected: known.expected, ...(known.material ? { material: known.material } : {}) });
        w.cases = w.cases.map(item => item === known ? saved : item);
      } catch (cause) { casesFailed = { cause }; break; }
    }
    if (casesFailed) {
      w.saveFailure = { ...casesFailed, cases: true, title: readText("workbench.skill-improve.saved-cases-failed", { n: w.fields.name.trim() }) };
      w.saving = false;
      if (view.workshop === w) draw("au-failure");
      return;
    }
    let turned: { off: boolean; failure?: KitFailure; missing?: boolean } = { off: false };
    if (w.source && w.kind === "copy" && w.turnOffSource) {
      const entry = c.skills().find(item => item.skill.ref.install_id === w.source!.install_id && item.skill.ref.skill_id === w.source!.skill_id);
      turned = !entry ? { off: false, missing: true } : await setState(project, entry.skill, "off", w.scope).then(() => ({ off: true }), cause => ({ off: false, failure: { cause } }));
    }
    await c.reload();
    const current = view.workshop === w, name = w.fields.name.trim();
    if (current) { view.workshop = undefined; c.showOwn(w.scope, result.skill_id); draw("detail"); }
    if (w.kind === "own") say(readText("workbench.skill-improve.saved-own", { n: name }));
    else if (turned.failure) c.fail(turned.failure.cause, readText("workbench.skill-improve.saved-copy-original-still-on", { n: name }));
    else if (turned.missing) say(readText("workbench.skill-improve.saved-copy-original-still-on", { n: name }) + " " + readText("workbench.skill-improve.original-missing"), "danger");
    else say(readText(turned.off ? "workbench.skill-improve.saved-copy" : "workbench.skill-improve.saved-new", { n: name }), "success");
    return;
  } catch (cause) {
    const field = fieldOf(cause) as FieldName;
    if (field && field in w.fields) { w.errors = { [field]: { cause } }; w.tab = "edit"; }
    else w.saveFailure = { cause };
  } finally { w.saving = false; }
  if (view.workshop === w) draw(Object.keys(w.errors).length ? "au-error" : "au-failure");
}

export type EditorTurns = ReturnType<typeof editorTurns>;

export function editorTurns(
  c: WritingContext,
  isDirty: (w: Workshop) => boolean = () => false,
  confirmDiscard: () => Promise<boolean> = async () => true,
) {
  const { project, view, draw } = c;

  async function ask(w: Workshop): Promise<void> {
    if (w.asking || w.saving || !w.ask.trim()) return;
    w.asking = true; w.askFailure = undefined; w.askAnswer = undefined; w.changed = undefined; draw("sk-ask");
    try {
      const next = await revise(project, w, w.ask);
      if (view.workshop !== w) return;
      if (next.json_invalid) w.askAnswer = { text: next.answer ?? "", truncated: next.truncated };
      else {
        w.changed = changedFields(sentFields(w.fields), next);
        w.fields = fieldsOf(next); w.fieldsTruncated = next.truncated; w.placeholderBase = undefined; w.ask = "";
      }
    } catch (cause) { w.askFailure = { cause }; }
    w.asking = false;
    if (view.workshop === w) draw("sk-ask");
  }

  async function replay(w: Workshop, caseId: string): Promise<void> {
    const known = w.cases.find(item => item.case_id === caseId);
    if (w.running || !known) return;
    w.running = caseId; w.runFailure = undefined; w.side = "try"; if (w.tab !== "edit") w.tab = "try";
    draw();
    const tried = JSON.stringify(sentFields(w.fields));
    // Saving this example replaces the row, even if its ID stays the same.
    const current = () => view.workshop === w && w.cases.includes(known);
    try {
      const trial = await runTrial(project, w, caseFieldsOf(known));
      if (current()) w.trial = { case_id: caseId, ...trial, fields: tried };
    } catch (cause) { if (current()) w.runFailure = { cause, case_id: caseId }; }
    finally { w.running = undefined; }
    if (view.workshop === w) drawCase(w, !current() ? undefined : w.runFailure ? "sk-side" : "sk-replay");
  }

  function clearTrial(w: Workshop, caseId: string) {
    if (w.trial?.case_id === caseId) w.trial = undefined;
    if (w.runFailure?.case_id === caseId) w.runFailure = undefined;
  }

  async function saveCase(w: Workshop): Promise<void> {
    const form = w.caseForm;
    if (!form || w.savingCase || w.saving) return;
    w.unfinishedCase = false;
    w.caseErrors = {};
    for (const key of ["title", "task", "expected"] as const) if (!form[key]?.trim()) w.caseErrors[key] = readText("workbench.skill-improve.case-error-empty");
    if (Object.keys(w.caseErrors).length) return draw("sk-case");
    const fields = caseFieldsOf(form), sent = JSON.stringify(form);
    const previous = w.cases.find(item => item.case_id === form.case_id);
    if (w.skill_id) { w.savingCase = true; draw(); }
    try {
      const kept = w.skill_id ? await putCase(project, w.scope, w.skill_id, fields, previous?.local ? undefined : form.case_id)
        : { ...fields, case_id: form.case_id ?? `local-${crypto.randomUUID()}`, local: true as const };
      if (view.workshop !== w || w.caseForm !== form) return;
      // A local example can receive its first stored ID after a partial save.
      const at = previous ? w.cases.indexOf(previous) : -1;
      if (at >= 0) w.cases[at] = kept; else w.cases.push(kept);
      if (w.saveFailure?.cases && !w.cases.some(item => item.local)) w.saveFailure = undefined;
      if (form.case_id) clearTrial(w, form.case_id);
      if (JSON.stringify(form) === sent) w.caseForm = undefined;
      else form.case_id = kept.case_id;
    } catch (cause) {
      if (view.workshop !== w || w.caseForm !== form) return;
      w.caseErrors = { title: { cause } };
    } finally { w.savingCase = false; }
    drawCase(w, w.caseForm ? "sk-case" : "sk-side");
  }

  function drawCase(w: Workshop, focus?: WritingFocus) {
    const active = c.root.ownerDocument?.activeElement;
    if (w.caseForm && active?.matches("[data-sk-case]") && c.root.contains(active)) {
      const field = active as HTMLInputElement | HTMLTextAreaElement;
      const { selectionStart, selectionEnd } = field;
      draw();
      const current = c.root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-sk-case="${field.dataset.skCase}"]`);
      current?.focus();
      current?.setSelectionRange(selectionStart, selectionEnd);
    } else draw(focus);
  }

  async function dropCase(w: Workshop, caseId: string): Promise<void> {
    const known = w.cases.find(item => item.case_id === caseId);
    if (!known) return;
    if (!known.local && w.skill_id) await removeCase(project, w.scope, w.skill_id, caseId);
    w.cases = w.cases.filter(item => item.case_id !== caseId);
    if (w.saveFailure?.cases && !w.cases.some(item => item.local)) w.saveFailure = undefined;
    clearTrial(w, caseId);
    if (view.workshop === w) draw("sk-side");
  }

  async function run(w: Workshop, name: string, value: string | undefined): Promise<void> {
    if (name === "sk-close") {
      if (w.saving) return;
      if (isDirty(w) && !await confirmDiscard()) return;
      if (view.workshop === w) { view.workshop = undefined; draw("detail"); }
      return;
    }
    if (name === "au-applies") { w.fields.applies_to = value as Fields["applies_to"]; delete w.errors.applies_to; return draw("au-applies"); }
    if (name === "sk-tab") { w.tab = value as Workshop["tab"]; if (w.tab !== "edit") w.side = w.tab; return draw("sk-tab"); }
    if (name === "sk-side") { w.side = value as Workshop["side"]; w.tab = w.side; return draw("sk-side"); }
    if (name === "sk-compare") { w.compare = value as Workshop["compare"]; return draw("sk-side"); }
    if (name === "sk-out" && value) { const [consumer, side] = value.split(":"); w.out = { consumer: consumer!, side: side as "editing" }; w.compare = "out"; w.side = w.tab = "compare"; return draw("sk-side"); }
    if (name === "sk-run" && value) return replay(w, value);
    if ((name === "sk-save" || name === "sk-case-edit") && !w.savingCase && caseFormDirty(w)) {
      w.side = w.tab = "try"; w.unfinishedCase = true;
      return draw("sk-case");
    }
    if (name === "sk-case-add") { w.caseForm = { title: "", task: "", expected: "" }; w.caseErrors = {}; return draw("sk-case"); }
    if (name === "sk-case-edit" && value) { const known = w.cases.find(item => item.case_id === value); if (known) { w.caseForm = { ...known }; w.caseErrors = {}; } return draw("sk-case"); }
    if (name === "sk-case-cancel") { w.caseForm = undefined; w.unfinishedCase = false; return draw("sk-side"); }
    if (name === "sk-case-remove" && value) return dropCase(w, value);
    if (name === "sk-save") return saveWorkshop(c, w);
  }

  return { ask, saveCase, run };
}

export function skillActions(c: WritingContext, edit: EditorTyping) {
  const { project, view, draw, say } = c;
  let removed: { key: string; source: SkillAuthoredSource; state: SkillCatalogEntry["state"] } | undefined;
  let undeleting = false;

  async function undelete(): Promise<void> {
    if (!removed || undeleting) return;
    undeleting = true;
    const { source, state } = removed;
    let skillId: string;
    try {
      try { skillId = (await saveSkill(project, { scope: source.scope, fields: fieldsOfSource(source) }, removed.key)).skill_id; }
      catch (cause) { c.fail(cause, readText("workbench.skill-authoring.restore-failed", { n: source.name }), () => void undelete().catch(error => c.fail(error))); return; }
      removed = undefined;
      await c.reload();
      const entry = c.showOwn(source.scope, skillId);
      if (entry && state !== "off") { await setState(project, entry.skill, state); await c.reload(); c.showOwn(source.scope, skillId); }
      draw("detail");
      say(readText("workbench.skill-authoring.restored", { n: source.name }));
    } finally { undeleting = false; }
  }

  async function open(name: string, entry: SkillEntry, origin: HTMLElement): Promise<void> {
    if (name === "au-auto") { await setState(project, entry.skill, "auto"); await c.reload(); return say(readText("workbench.skill-authoring.now-auto", { n: entry.name })); }
    if (name === "skill-delete") {
      const confirmed = await globalThis.molisWorkPageConfirm({
        title: readText("workbench.skill-authoring.delete-confirm-title", { n: entry.name }),
        body: readText("workbench.skill-authoring.delete-confirm-body"),
        confirmLabel: readText("common.control.delete"),
        tone: "danger",
      });
      if (!confirmed) return;
      const source = await readSource(project, entry.skill);
      await removeSkill(project, entry.skill);
      removed = { key: crypto.randomUUID(), source, state: entry.skill.state };
      view.item = undefined;
      await c.reload();
      draw("detail");
      return say(readText("workbench.skill-authoring.deleted", { n: source.name }), "success", { label: readText("workbench.skill-authoring.restore-content"), attrs: act("au-undelete") });
    }
    // Both edit and copy can finish after the person has left the originating detail.
    const current = () => origin.isConnected && view.item === entry.key && !view.asking && !view.workshop;
    let next: Parameters<EditorTyping["opened"]>[0];
    try {
      if (name === "skill-edit") {
        const scope = entry.skill.pack.scope, skillId = entry.skill.ref.skill_id;
        const [source, cases] = await Promise.all([readSource(project, entry.skill), listCases(project, scope, skillId)]);
        const fields = fieldsOfSource(source);
        next = { scope, kind: "own", skill_id: skillId, fields, live: fields, name: entry.name, cases };
      } else {
        const copy = await readSourceFields(project, c.pageScope, { ref: entry.skill.ref });
        next = { scope: c.pageScope, kind: "copy", fields: copy.fields, live: copy.fields, source: copy.source, name: copy.source.name };
      }
    } catch (cause) {
      if (current()) throw cause;
      return;
    }
    if (current()) edit.opened(next);
  }

  async function start(name: string, value: string | undefined, origin: HTMLElement): Promise<boolean> {
    if (name === "skill-new") { view.asking = { scope: c.pageScope, intent: "" }; view.workshop = undefined; view.detail = true; draw("au"); return true; }
    if (name === "au-undelete") {
      const button = origin as HTMLButtonElement;
      button.disabled = true;
      try { await undelete(); return true; } finally { button.disabled = false; }
    }
    if (name !== "skill-edit" && name !== "skill-copy" && name !== "skill-delete" && name !== "au-auto") return false;
    const entry = c.skillOf(value);
    if (!entry) return true;
    (origin as HTMLButtonElement).disabled = true;
    try { await open(name, entry, origin); return true; } finally { if (origin.isConnected) (origin as HTMLButtonElement).disabled = false; }
  }

  function decorate(box: HTMLElement, entry: SkillEntry): void {
    box.querySelector(":scope > header")?.insertAdjacentHTML("afterend", ownership(entry.key, c.isMine(entry.skill)));
  }

  return { start, decorate };
}

const FOCUS: Record<string, string> = {
  "au-error": '[aria-invalid="true"]', "au-failure": ".au-failure", "sk-title": "#sk-title", "sk-ask": "[data-sk-ask-input]", "sk-replay": "[data-sk-replay] .mw-replay-grid",
  "sk-case": "[data-sk-case-form] [aria-invalid='true'], [data-sk-case-form] input", "sk-side": ".sk-side-tabs .is-active", "sk-tab": ".sk-narrow-tabs .is-active",
};

function focusIn(body: HTMLElement, where?: string): void {
  if (!where?.startsWith("au") && !where?.startsWith("sk-")) return;
  const target = FOCUS[where] ?? (where === "au-applies" || where === "au-scope" ? `[data-kit-act="${where}"][aria-pressed="true"]` : "[data-au-field]");
  const found = body.querySelector<HTMLElement>(target);
  if (where === "sk-replay") found?.setAttribute("tabindex", "-1");
  (found ?? body.querySelector<HTMLElement>("#sk-title, #au-title"))?.focus();
}

function listen(c: WritingContext, edit: EditorTyping, turns: EditorTurns): void {
  const { root, view, fail } = c;
  root.addEventListener("input", event => {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement, w = view.workshop;
    if (view.asking && target.dataset?.auField === "intent") {
      view.asking.intent = target.value;
      const go = root.querySelector<HTMLButtonElement>('[data-kit-act="au-draft"]');
      if (go) go.disabled = !view.asking.intent.trim();
      return;
    }
    if (!w) return;
    if (target.dataset?.auField) { if (!(event as InputEvent).isComposing) edit.typedField(w, target); }
    else if (target.dataset?.skPlaceholder) { if (!(event as InputEvent).isComposing) edit.typedPlaceholder(w, target as HTMLInputElement); }
    else if (target.dataset?.skAskInput !== undefined) w.ask = target.value;
    else if (target.dataset?.skCase && w.caseForm) {
      w.caseForm[target.dataset.skCase as "title"] = target.value;
      if (w.unfinishedCase && !caseFormDirty(w)) {
        w.unfinishedCase = false;
        root.querySelector("[data-sk-unfinished]")?.remove();
      }
    }
  });
  root.addEventListener("compositionend", event => {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement, w = view.workshop;
    if (!w) return;
    if (target.dataset?.auField) edit.typedField(w, target);
    else if (target.dataset?.skPlaceholder) edit.typedPlaceholder(w, target as HTMLInputElement);
  });
  root.addEventListener("change", event => {
    const target = event.target as HTMLInputElement;
    if (view.workshop && target.dataset?.skTurnOff !== undefined) view.workshop.turnOffSource = target.checked;
  });
  root.addEventListener("submit", event => {
    const form = event.target as HTMLElement;
    if (!form.matches("[data-au], [data-sk-ask], [data-sk-case-form]")) return;
    event.preventDefault();
    const w = view.workshop;
    if (!w) return;
    if (form.matches("[data-sk-ask]") && !form.hasAttribute("data-busy")) { root.querySelector<HTMLElement>("[data-sk-ask-input]")?.focus(); void turns.ask(w).catch(cause => fail(cause)); }
    if (form.matches("[data-sk-case-form]")) void turns.saveCase(w).catch(cause => fail(cause));
  });
}

const hasText = (value?: string) => Boolean(value?.trim());
function caseFormDirty(w: Workshop): boolean {
  const form = w.caseForm;
  if (!form) return false;
  const previous = w.cases.find(item => item.case_id === form.case_id);
  if (!previous) return hasText(form.title) || hasText(form.task) || hasText(form.expected) || hasText(form.material);
  return JSON.stringify(caseFieldsOf(form)) !== JSON.stringify(caseFieldsOf(previous));
}
const workshopDirty = (w: Workshop) =>
  JSON.stringify(sentFields(w.opened)) !== JSON.stringify(sentFields(w.fields))
  || hasText(w.ask) || Object.keys(w.replacements).length > 0 || w.cases.some(item => item.local) || caseFormDirty(w);
const confirmDiscard = (): Promise<boolean> =>
  globalThis.molisWorkPageConfirm({
    title: readText("workbench.skill-improve.discard-title"),
    body: readText("workbench.skill-improve.discard-body"),
    confirmLabel: readText("workbench.skill-improve.discard-confirm"),
    tone: "danger",
  });

export function skillWriting(page: WritingPage) {
  const c = writingContext(page), { project, view, draw } = c;
  const edit = editorTyping(c), turns = editorTurns(c, workshopDirty, confirmDiscard), skill = skillActions(c, edit);
  listen(c, edit, turns);

  async function fromSentence(name: string, value: string | undefined): Promise<void> {
    const asking = view.asking!;
    if (name === "au-drop") {
      if (asking.busy) return;
      if (hasText(asking.intent) && !await confirmDiscard()) return;
      if (view.asking === asking) { view.asking = undefined; return draw("detail"); }
      return;
    }
    if (name === "au-scope") { asking.scope = value as SkillScope; return draw("au-scope"); }
    if (name === "au-self") return edit.opened({ scope: asking.scope, kind: "new", fields: blank(), name: "" });
    if (name !== "au-draft" || asking.busy) return;
    asking.busy = true; asking.failure = undefined; draw();
    try {
      const fields = await draftFromSentence(project, asking.intent);
      if (asking.scope === "home" && fields.applies_to !== "assistant" && fields.applies_to !== "both"
        && !skillScenes("home").some(row => row.scene === fields.applies_to)) {
        fields.applies_to = "assistant";
      }
      if (view.asking === asking) edit.opened({ scope: asking.scope, kind: "new", fields, truncated: fields.truncated, name: "" });
    } catch (cause) { asking.busy = false; asking.failure = { cause }; if (view.asking === asking) draw("au-failure"); }
  }

  async function run(name: string, value: string | undefined, origin: HTMLElement): Promise<void> {
    if (await skill.start(name, value, origin)) return;
    if (view.asking && name.startsWith("au-")) return fromSentence(name, value);
    if (view.workshop) return turns.run(view.workshop, name, value);
  }

  function leaving(name: string): true | Promise<boolean> {
    if (name.startsWith("au-") || name.startsWith("sk-") || (name.startsWith("skill-") && name !== "skill-new")) return true;
    const asking = view.asking, workshop = view.workshop;
    const leaveAsking = Boolean(asking && (!asking.busy || name === "skill-new")), leaveWorkshop = Boolean(workshop && !workshop.saving);
    if (!leaveAsking && !leaveWorkshop) return true;
    const dirty = (leaveAsking && hasText(asking!.intent)) || (leaveWorkshop && workshopDirty(workshop!));
    const clear = () => {
      if (leaveAsking && view.asking === asking && !asking!.busy) view.asking = undefined;
      if (leaveWorkshop && view.workshop === workshop && !workshop!.saving) view.workshop = undefined;
    };
    if (!dirty) { clear(); return true; }
    return confirmDiscard().then(ok => {
      if (!ok || view.asking !== asking || view.workshop !== workshop) return false;
      clear(); return true;
    });
  }

  return {
    run, leaving, decorate: skill.decorate,
    editing() {
      const { asking, workshop: w } = view;
      return Boolean(asking && (asking.busy || hasText(asking.intent))
        || w && (w.saving || w.savingCase || w.asking || w.running || workshopDirty(w)));
    },
    focus(body: HTMLElement, where?: string) {
      const alert = (selector: string, failure?: KitFailure) => {
        const box = failure && body.querySelector(selector);
        if (!box) return;
        const words = document.createElement("p");
        box.append(words);
        molisWorkRequest.show(words, failure.cause, globalThis.t.text("workbench.kit.host-did-not-respond"));
      };
      const w = view.workshop;
      alert(".au-failure", w ? w.saveFailure : view.asking?.failure);
      if (w) {
        alert(".sk-ask-failure", w.askFailure);
        alert(".sk-run-failure", w.runFailure);
        for (const [field, problem] of Object.entries(w.errors)) {
          if (typeof problem !== "object") continue;
          const line = body.querySelector('[data-au-error="' + field + '"]');
          if (line) molisWorkRequest.show(line, problem.cause, globalThis.t.text("workbench.skill-improve.save-failed"));
        }
        const title = w.caseErrors.title;
        const line = body.querySelector("#sk-case-title-error");
        if (line && typeof title === "object") molisWorkRequest.show(line, title.cause, globalThis.t.text("workbench.skill-improve.save-failed"));
      }
      focusIn(body, where);
    },
    asking: () => view.asking && askingMarkup(view.asking, Boolean(project)),
    workshop: () => view.workshop && workshopMarkup(view.workshop),
  };
}
