import type { SkillAuthoredFields, SkillCaseFields } from "@molis-ai/molis-work-contracts/services/skills";
import { check, setState } from "./authoring.js";
import { fieldOf, fieldsOf, type KitFailure, putCase, removeCase, revise, runTrial, saveSkill, sentFields, type Fields, type Workshop } from "./editor.js";
import type { FieldName, WritingContext } from "./writing-context.js";
import { readText } from "./common.js";

// What the person does in the open form: ask the assistant to change it, keep known answers and try them, look at a comparison, and
// save it, which takes effect at once. Leaving the form leaves what was typed.

const changedFields = (before: SkillAuthoredFields, after: SkillAuthoredFields) =>
  (["name", "description", "when_not_to_use", "argument_hint", "applies_to", "body"] as const).filter(key => (before[key] ?? "") !== (after[key] ?? "")).length;
const caseFieldsOf = (form: SkillCaseFields): SkillCaseFields => ({ title: form.title.trim(), task: form.task, expected: form.expected, ...(form.material?.trim() ? { material: form.material } : {}) });

export type EditorTurns = ReturnType<typeof editorTurns>;

export function editorTurns(
  c: WritingContext,
  isDirty: (w: Workshop) => boolean = () => false,
  confirmDiscard: () => Promise<boolean> = async () => true,
) {
  const { project, view, draw, say } = c;
  // Model settings are Home-wide: a project settings path has no models page.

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
    try {
      const result = await runTrial(project, w, caseFieldsOf(known));
      if (view.workshop === w) w.trial = { case_id: caseId, result, fields: tried };
    } catch (cause) {
      w.runFailure = { cause };
    } finally { w.running = undefined; }
    if (view.workshop === w) draw(w.runFailure ? "sk-side" : "sk-replay");
  }
  /** A known answer of a saved Skill is kept with it at once; one of a Skill not saved yet stays on the page until the Skill is saved. */
  async function saveCase(w: Workshop): Promise<void> {
    const form = w.caseForm;
    if (!form) return;
    w.caseErrors = {};
    for (const key of ["title", "task", "expected"] as const) if (!form[key]?.trim()) w.caseErrors[key] = readText("workbench.skill-improve.case-error-empty");
    if (Object.keys(w.caseErrors).length) return draw("sk-case");
    const fields = caseFieldsOf(form);
    try {
      const kept = w.skill_id ? await putCase(project, w.scope, w.skill_id, fields, w.cases.some(item => item.local && item.case_id === form.case_id) ? undefined : form.case_id) : { ...fields, case_id: form.case_id ?? `local-${crypto.randomUUID()}`, local: true as const };
      if (view.workshop !== w || w.caseForm !== form) return;
      const at = w.cases.findIndex(item => item.case_id === kept.case_id);
      if (at >= 0) w.cases[at] = kept; else w.cases.push(kept);
      if (w.trial?.case_id === kept.case_id) w.trial = undefined;
      w.caseForm = undefined; draw("sk-side");
    } catch (cause) { w.caseErrors = { title: { cause } }; if (view.workshop === w) draw("sk-case"); }
  }
  async function dropCase(w: Workshop, caseId: string): Promise<void> {
    const known = w.cases.find(item => item.case_id === caseId);
    if (!known) return;
    if (!known.local && w.skill_id) await removeCase(project, w.scope, w.skill_id, caseId);
    w.cases = w.cases.filter(item => item.case_id !== caseId);
    if (w.trial?.case_id === caseId) w.trial = undefined;
    if (view.workshop === w) draw("sk-side");
  }

  /** After saving a copy, the original is turned off on this page's place, where the copy now applies (a general Skill installed at
   *  Home is set per project); offered only when the copy goes here. The notice says so only when it was. */
  async function turnOffSource(w: Workshop): Promise<{ off: boolean; failure?: KitFailure; missing?: boolean }> {
    const source = w.source;
    if (!source || w.kind !== "copy" || !w.turnOffSource) return { off: false };
    const entry = c.skills().find(item => item.skill.ref.install_id === source.install_id && item.skill.ref.skill_id === source.skill_id);
    if (!entry) return { off: false, missing: true };
    return setState(project, entry.skill, "off", w.scope).then(() => ({ off: true }), cause => ({ off: false, failure: { cause } }));
  }
  /** The known answers written before the Skill was saved, kept with it now; the first that cannot be kept is said. */
  async function keepCases(w: Workshop, skillId: string): Promise<KitFailure | undefined> {
    for (const known of w.cases.filter(item => item.local)) {
      try {
        const saved = await putCase(project, w.scope, skillId, { title: known.title, task: known.task, expected: known.expected, ...(known.material ? { material: known.material } : {}) });
        w.cases = w.cases.map(item => item === known ? saved : item);
      }
      catch (cause) { return { cause }; }
    }
  }
  async function save(w: Workshop): Promise<void> {
    if (w.saving || w.asking) return;
    w.errors = check(w.fields);
    if (Object.keys(w.errors).length) { w.tab = "edit"; return draw("au-error"); }
    w.saving = true; w.saveFailure = undefined; draw();
    try {
      const result = await saveSkill(project, { scope: w.scope, ...(w.skill_id ? { skill_id: w.skill_id } : {}), fields: sentFields(w.fields),
        ...(w.source ? { lineage: { source: w.source, replacements: { ...w.replacements } } } : {}) });
      w.skill_id = result.skill_id;
      const casesFailed = await keepCases(w, result.skill_id);
      if (casesFailed) {
        w.saveFailure = { ...casesFailed, title: readText("workbench.skill-improve.saved-cases-failed", { n: w.fields.name.trim() }) };
        w.saving = false;
        if (view.workshop === w) draw("au-failure");
        return;
      }
      const turned = await turnOffSource(w);
      await c.reload();
      const current = view.workshop === w, name = w.fields.name.trim();
      if (current) view.workshop = undefined;
      if (current) c.showOwn(w.scope, result.skill_id);
      if (current) draw("detail");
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

  /** One of the open form's actions; nothing when it is not one. */
  async function run(w: Workshop, name: string, value: string | undefined): Promise<void> {
    if (name === "sk-close") {
      if (w.saving) return;
      if (isDirty(w) && !await confirmDiscard()) return;
      if (view.workshop === w) { view.workshop = undefined; draw("detail"); }
      return;
    }
    if (name === "au-applies") {
      w.fields.applies_to = value as Fields["applies_to"];
      delete w.errors.applies_to;
      return draw("au-applies");
    }
    if (name === "sk-tab") { w.tab = value as Workshop["tab"]; if (w.tab !== "edit") w.side = w.tab; return draw("sk-tab"); }
    if (name === "sk-side") { w.side = value as Workshop["side"]; w.tab = w.side; return draw("sk-side"); }
    if (name === "sk-compare") { w.compare = value as Workshop["compare"]; return draw("sk-side"); }
    if (name === "sk-out" && value) { const [consumer, side] = value.split(":"); w.out = { consumer: consumer!, side: side as "editing" }; w.compare = "out"; w.side = w.tab = "compare"; return draw("sk-side"); }
    if (name === "sk-run" && value) return replay(w, value);
    if (name === "sk-case-add") { w.caseForm = { title: "", task: "", expected: "" }; w.caseErrors = {}; return draw("sk-case"); }
    if (name === "sk-case-edit" && value) { const known = w.cases.find(item => item.case_id === value); if (known) { w.caseForm = { ...known }; w.caseErrors = {}; } return draw("sk-case"); }
    if (name === "sk-case-cancel") { w.caseForm = undefined; return draw("sk-side"); }
    if (name === "sk-case-remove" && value) return dropCase(w, value);
    if (name === "sk-save") return save(w);
  }

  return { ask, saveCase, run };
}
