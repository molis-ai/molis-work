/**
 * Making a Skill better (specs/skill-packs/authoring-path-design.md; decision 70: saving takes effect, only the latest is kept): the
 * known answers kept with the person's own Skills, trying the form against one, 「告诉助理怎么改」, and the sources of copies, over the
 * catalog's own snapshot. Saving is the install provider's (`saveOwnSkill` in `skill-authoring.ts`); nothing here changes a Skill.
 *
 * A try calls only the Host's text model, with no tools, workspace or actions, so by construction it changes nothing in a project
 * and sends nothing out (PWA-16), and nothing of it is kept. It runs as a `trial` observation source, which reports and effect
 * figures leave out (PWA-83).
 */
import { builtinActiveSkillScenes, skillAudienceActive, type ActiveSkillScene } from "../memory/memory-plugin-scene.js";
import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, type OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { materialPrompt, promptRequest } from "./instructions.js";
import { skillEntriesOf, type SkillAppliesTo } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { SKILLS_PROVIDER_ID, skillErrors,
  type SkillAuthoredFields, type SkillWorkshopFields, type SkillFieldsProposal, type SkillCase, type SkillCaseFields, type SkillCaseListRequest, type SkillCasePutRequest, type SkillCaseRemoveRequest, type SkillCatalogEntry,
  type SkillReviseRequest, type SkillScope, type SkillSourceFields, type SkillSourceReadRequest, type SkillSourceRef, type SkillTrial, type SkillTrialCell,
  type SkillTrialConsumer, type SkillTrialRunRequest, type SkillTrialVerdict } from "@molis-ai/molis-work-contracts/services/skills";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { textModelAvailability, textModelRequired, type HostTextCommitResult, hostTextForCommit, type HostCompleteText, type HostTextRequestOptions } from "../host-complete-text.js";
import { observeHostTextUsage } from "../host-text-observation.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { SKILL_REVISE, SKILL_TRIAL, SKILL_TRIAL_JUDGE, TRIAL_ASSISTANT } from "./system-prompts.js";
import { isOwnSkill, skillFields, type CatalogSkill, type SkillCatalogPorts } from "./skill-catalog.js";
import { skillCases, type SkillCaseStore } from "./skill-cases.js";
import { SKILL_REVISE_OUTPUT, type SkillFieldReply } from "./skill-field-reply.js";

export type SkillModel = (prompt: OwnedPrompt, data: Readonly<Record<string, unknown>>, options: HostTextRequestOptions, duty?: OwnedPrompt) => Promise<HostTextCommitResult>;

/** Drafts, revisions, trials and their judge always use this Home's registered text. Only the transport can be injected. */
export function skillModel(home: string, completion?: HostCompleteText | null): SkillModel | undefined {
  const complete = hostTextForCommit(home, completion);
  if (!complete) return;
  return (prompt, data, options, duty) => {
    const sent = materialPrompt(home, prompt, fencedMaterials(data, randomBytes(8).toString("hex")), SKILLS_PROVIDER_ID);
    if (duty) sent.selectInternal(duty);
    return complete(sent.user, promptRequest(sent, options));
  };
}

export interface SkillWorkshopPorts {
  cases: SkillCaseStore;
  withSkills: SkillCatalogPorts["withSkills"];
  /** The configured text model; absent when there is none. */
  model(): SkillModel | undefined;
}

/** The entries a Skill is tried in: the Assistant and the active plugin scenes `applies_to` names. */
const consumersOf = (appliesTo: SkillAppliesTo, scenes: ReadonlyMap<string, ActiveSkillScene>): SkillTrialConsumer[] => skillEntriesOf(appliesTo, [...scenes.keys()]);
const scenesForScope = (scenes: ReadonlyMap<string, ActiveSkillScene> | undefined, scopeRef: string): ReadonlyMap<string, ActiveSkillScene> => {
  const active = scenes ?? builtinActiveSkillScenes();
  if (scopeRef !== "home") return active;
  return new Map([...active.entries()].filter(([, info]) => info.scope !== "project"));
};
const sourceOf = (skill: CatalogSkill): SkillSourceRef => ({ install_id: skill.ref.install_id, plugin_id: skill.pack.plugin_id, skill_id: skill.ref.skill_id,
  name: (skill.display ?? skill.declaration).name });
const sameSkill = (skill: CatalogSkill, source: Pick<SkillSourceRef, "install_id" | "skill_id">) => skill.ref.install_id === source.install_id && skill.ref.skill_id === source.skill_id;
/** Each placeholder the person replaced, replaced again in a text that has it. */
const replaced = (text: string, replacements: Record<string, string>) =>
  Object.entries(replacements).reduce((value, [placeholder, own]) => own ? value.split(placeholder).join(own) : value, text);
const withReplacements = (fields: SkillAuthoredFields, replacements: Record<string, string>): SkillAuthoredFields =>
  ({ ...fields, body: replaced(fields.body, replacements), description: replaced(fields.description, replacements),
    ...(fields.when_not_to_use ? { when_not_to_use: replaced(fields.when_not_to_use, replacements) } : {}) });

/** Hydrate a saved body only from the caller's own installation in this scope. A stale
 * editor must never send a different revision of the method to the model. */
function workshopFields(input: SkillWorkshopFields, saved?: CatalogSkill): SkillAuthoredFields {
  if (typeof input.body === "string") return { ...input, body: input.body };
  if (!saved || !isOwnSkill(saved) || saved.ref.skill_id !== input.body.skill_id) throw skillErrors.authored_unknown("Authored skill missing in this scope", { key: "workbench.skill-authoring.error.not-found" });
  const body = skillFields(saved).body;
  if (createHash("sha256").update(body).digest("hex") !== input.body.sha256) {
    throw skillErrors.authored_invalid("Skill body changed", { key: "workbench.skill-authoring.error.body-changed" }, { field: "body" });
  }
  return { ...input, body };
}

/** A known answer as kept: trimmed; an empty required field is refused by name. */
function checkedCase(input: SkillCaseFields): SkillCaseFields {
  const title = input.title.trim(), task = input.task.trim(), expected = input.expected.trim(), material = input.material?.trim();
  if (!title) throw skillErrors.case_invalid("Missing skill case title", { key: "workbench.skill-authoring.error.case-title" }, { field: "title" });
  if (!task) throw skillErrors.case_invalid("Missing skill case task", { key: "workbench.skill-authoring.error.case-task" }, { field: "task" });
  if (!expected) throw skillErrors.case_invalid("Missing skill case expected", { key: "workbench.skill-authoring.error.case-expected" }, { field: "expected" });
  return { title, task, expected, ...(material ? { material } : {}) };
}

/** The form's verdict: any of its cells differs, else any is not judged, else it matches. */
const overall = (cells: readonly SkillTrialCell[]): SkillTrialVerdict => {
  const editing = cells.filter(cell => cell.side === "editing");
  return editing.some(cell => cell.verdict === "differs") ? "differs" : editing.some(cell => cell.verdict !== "match") ? "unknown" : "match";
};

interface TrialJudgement { results: Array<{ index: number; verdict: "match" | "differs"; differences: string[] }> }
const TRIAL_JUDGEMENT_SCHEMA = { type: "object", properties: { results: { type: "array", items: {
  type: "object", properties: { index: { type: "integer", minimum: 0 }, verdict: { enum: ["match", "differs"] }, differences: { type: "array", items: { type: "string" } } },
  required: ["index", "verdict", "differences"],
} } }, required: ["results"] } as const;

export class SkillWorkshop {
  constructor(private readonly ports: SkillWorkshopPorts, private readonly home: string) {}

  private get store() { return this.ports.cases; }

  /** The authored packages visible to the workshop. Known answers belong to their package, independently of scoped enablement. */
  private scopes(caller: ActionCallContext): string[] {
    return caller.project_id && caller.project_id !== PERSONAL_SPACE_PROJECT_ID ? ["home", caller.project_id] : ["home"];
  }

  private scopeRef(caller: ActionCallContext, scope: SkillScope): string {
    if (scope === "home") return "home";
    if (caller.project_id === PERSONAL_SPACE_PROJECT_ID) {
      throw skillErrors.authored_invalid("Project scope unavailable for personal skills", { key: "workbench.skill-authoring.error.personal-scope" }, { field: "scope" });
    }
    if (!caller.project_id) throw skillErrors.scope_mismatch("Project skill requires a project", { key: "workbench.skill-catalog.error.project-required" });
    return caller.project_id;
  }

  /** The person's own Skill of this id in the scope, in this snapshot. */
  private own(skills: readonly CatalogSkill[], scope: SkillScope, skillId: string): CatalogSkill | undefined {
    return skills.find(skill => isOwnSkill(skill) && skill.pack.scope === scope && skill.ref.skill_id === skillId);
  }

  /** The known answers' owner: one of the person's own Skills that is saved in this scope, else `authored_unknown`. */
  private async ownCases(caller: ActionCallContext, scope: SkillScope, skillId: string): Promise<{ owner: string; skill: CatalogSkill }> {
    const scopeRef = this.scopeRef(caller, scope);
    const skill = await this.ports.withSkills(caller, skills => this.own(skills, scope, skillId));
    if (!skill) throw skillErrors.authored_unknown("Authored skill missing in this scope", { key: "workbench.skill-authoring.error.not-found" });
    return { owner: skillCases(scopeRef, skillId), skill };
  }

  async listCases(caller: ActionCallContext, input: SkillCaseListRequest): Promise<{ cases: SkillCase[] }> {
    return { cases: this.store.cases((await this.ownCases(caller, input.scope, input.skill_id)).owner) };
  }

  async putCase(caller: ActionExecutionContext, input: SkillCasePutRequest): Promise<SkillCase> {
    const { owner, skill } = await this.ownCases(caller, input.scope, input.skill_id), fields = checkedCase(input);
    await caller.beforeEffect();
    // The Skill read before the wait must still be the installed one when the answer is written (a removal in between is refused).
    const result = this.store.putCase(owner, fields, input.case_id, () => {
      try { skill.assertCurrent(); } catch { throw skillErrors.authored_unknown("Skill removed before saving the case", { key: "workbench.skill-authoring.error.case-unsaved" }); }
    });
    if (result === "missing") throw skillErrors.case_invalid("Skill case not found", { key: "workbench.skill-authoring.error.case-missing" }, { field: "case_id" });
    return result;
  }

  async removeCase(caller: ActionExecutionContext, input: SkillCaseRemoveRequest): Promise<{ case_id: string }> {
    const { owner } = await this.ownCases(caller, input.scope, input.skill_id);
    await caller.beforeEffect();
    if (!this.store.removeCase(owner, input.case_id)) throw skillErrors.case_invalid("Skill case not found", { key: "workbench.skill-authoring.error.case-missing" }, { field: "case_id" });
    return { case_id: input.case_id };
  }

  /** Trying and 「告诉助理怎么改」 are offered only while a text model is set up; otherwise they say where to set one up. */
  modelAvailability() { return textModelAvailability(() => this.ports.model()); }

  private model(): SkillModel {
    const model = this.ports.model();
    if (!model) throw textModelRequired();
    return model;
  }

  /**
   * 「告诉助理怎么改」: the model rewrites the form's fields by one sentence; they go back to the form whole, and nothing is saved. An
   * answer that came back is kept (decision 70, D-34): one that is not the fields as JSON leaves the form as it was and comes back as
   * `answer`, marked `json_invalid`. Only a cancel or a withdrawn model connection (C-09) ends it without an answer.
   */
  async revise(caller: ActionExecutionContext, input: SkillReviseRequest): Promise<SkillFieldsProposal> {
    const scopeRef = this.scopeRef(caller, input.scope), asked = input.instruction.trim();
    if (!asked) throw skillErrors.authored_invalid("Empty skill revision instruction", { key: "workbench.skill-authoring.error.instruction-required" }, { field: "instruction" });
    const { scopeScenes, saved } = await this.ports.withSkills(caller, (skills, scenes) => ({
      scopeScenes: scenesForScope(scenes, scopeRef),
      saved: typeof input.fields.body === "string" ? undefined : this.own(skills, input.scope, input.fields.body.skill_id),
    }));
    const fields = workshopFields(input.fields, saved);
    const complete = this.model(), authority = { signal: caller.signal,
      beforeDispatch: async () => { await caller.beforeEffect(); saved?.assertCurrent(); },
      onReceipt: observeHostTextUsage(this.home, caller, SKILL_REVISE.prompt_id) };
    await authority.beforeDispatch();
    const answer = await complete(SKILL_REVISE, { skill: fields, instruction: asked }, { ...authority, structured: SKILL_REVISE_OUTPUT });
    // Package identity protects the read at dispatch. The answer is for that snapshot,
    // even when another method in the same package was saved in the meantime.
    await caller.beforeEffect();
    answer.validateResult();
    const truncated = answer.kept === "truncated";
    if (answer.structured === undefined) return { ...fields, truncated, json_invalid: true, answer: answer.value };
    return { ...revisedFields(answer.structured as SkillFieldReply, fields, appliesTo => skillAudienceActive(appliesTo, scopeScenes)), truncated };
  }

  /**
   * Tries one known answer against the form: each entry the form applies to, with the Skill in effect (or the copy's source) beside
   * it, then one judge call over the results that arrived. Nothing is stored; the results come back whole. A cell whose call failed
   * or ran out of time is marked `failed` with its error code and the others are kept; when the judge call fails, the results come
   * back unjudged (`unknown`). Only when no cell answered does the try fail. A cancel or a withdrawn authority or model connection
   * (C-09) still ends the whole try with nothing.
   */
  async runTrial(caller: ActionExecutionContext, input: SkillTrialRunRequest): Promise<SkillTrial> {
    const scopeRef = this.scopeRef(caller, input.scope), known = checkedCase(input.case);
    const { live, scopeScenes } = await this.ports.withSkills(caller, (skills, scenes) => ({
      live: input.skill_id ? this.own(skills, input.scope, input.skill_id) ?? null : input.source ? skills.find(skill => sameSkill(skill, input.source!)) ?? null : undefined,
      scopeScenes: scenesForScope(scenes, scopeRef) }));
    if (live === null) throw input.skill_id ? skillErrors.authored_unknown("Authored skill missing in this scope", { key: "workbench.skill-authoring.error.not-found" }) : skillErrors.not_found("Original skill missing", { key: "workbench.skill-picks.gone" });
    const fields = workshopFields(input.fields, input.skill_id ? live : undefined);
    if (!fields.body.trim()) throw skillErrors.authored_invalid("Skill trial requires instructions", { key: "workbench.skill-authoring.error.body-required" }, { field: "body" });
    if (!skillAudienceActive(fields.applies_to, scopeScenes)) throw skillErrors.authored_invalid("Skill trial audience unavailable", { key: "workbench.skill-authoring.error.audience-unavailable" }, { field: "applies_to" });
    const complete = this.model(), authority = { signal: caller.signal,
      beforeDispatch: async () => { await caller.beforeEffect(); live?.assertCurrent(); } };
    const sides: Array<{ side: SkillTrialCell["side"]; fields: SkillAuthoredFields }> = [...live ? [{ side: "live" as const, fields: { ...skillFields(live), name: live.declaration.name } }] : [], { side: "editing", fields }];
    const runs = consumersOf(fields.applies_to, scopeScenes).flatMap(consumer => sides.map(side => ({ consumer, ...side })));
    // Each request owns its trial scope, even if another cell fails first.
    const tryOne = (prompt: OwnedPrompt, data: Readonly<Record<string, unknown>>, options?: Pick<HostTextRequestOptions, "structured" | "beforeDispatch">, duty?: OwnedPrompt) =>
      withObservationSource("trial", () => complete(prompt, data, { ...authority, ...options, onReceipt: observeHostTextUsage(this.home, caller, prompt.prompt_id) }, duty));
    await authority.beforeDispatch();
    // Every cell is waited for on its own: one that fails or runs out of time does not lose the others' results, which are paid for.
    const settled = await Promise.allSettled(runs.map(run => {
      // A scene may supply a duty in its Manifest. Its translated name and its id have no instructional meaning.
      const duty = run.consumer === "assistant" ? TRIAL_ASSISTANT : undefined;
      const role = duty?.body ?? scopeScenes.get(run.consumer)?.summary;
      const data = { ...(role ? { role } : {}), skill: { name: run.fields.name, body: run.fields.body }, task: known.task, ...(known.material ? { material: known.material } : {}) };
      return tryOne(SKILL_TRIAL, data, undefined, duty);
    }));
    const outputs = settled.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const failures = settled.flatMap(result => result.status === "rejected" ? [result.reason as unknown] : []);
    // C-09: a cancel, or a withdrawn authority or model connection, ends the whole try with nothing, whatever cells arrived.
    const stillCurrent = async () => {
      if (caller.signal?.aborted) throw caller.signal.reason;
      await caller.beforeEffect();
      for (const result of outputs) result.validateResult();
      for (const failure of failures) (failure as { validateResult?: () => void } | undefined)?.validateResult?.();
    };
    await stillCurrent();
    if (!outputs.length) throw failures[0];
    for (const failure of failures) hostLog.warn("skills", "trial_cell_failed", failure);
    // The judge sees only the results that arrived, numbered in that order.
    const arrived = settled.flatMap((result, index) => result.status === "fulfilled"
      ? [{ index, output: result.value.value.trim(), truncated: result.value.kept === "truncated" }] : []);
    const data = { expected: known.expected, results: arrived.map(({ output }, index) => ({ index, output })) };
    let judged: Array<Pick<SkillTrialCell, "verdict" | "differences">>, answer: HostTextCommitResult | undefined;
    try {
      answer = await tryOne(SKILL_TRIAL_JUDGE, data, { beforeDispatch: stillCurrent, structured: { name: "skill_trial_judge", schema: TRIAL_JUDGEMENT_SCHEMA } });
      judged = judgement(answer.structured as TrialJudgement | undefined, arrived.length);
    } catch (error) {
      // The results arrived and are paid for: a judge that failed or ran out of time leaves them unjudged. A cancel or a withdrawal
      // is checked below and still ends the try without them.
      if (caller.signal?.aborted) throw error;
      hostLog.warn("skills", "trial_judge_failed", error);
      judged = arrived.map(() => ({ verdict: "unknown" as const, differences: [] }));
    }
    const cells = runs.map((run, index): SkillTrialCell => {
      const at = arrived.findIndex(item => item.index === index), result = settled[index]!;
      if (at >= 0) return { consumer: run.consumer, side: run.side, output: arrived[at]!.output, truncated: arrived[at]!.truncated, ...judged[at]! };
      const reason = result.status === "rejected" ? result.reason as unknown : undefined;
      return { consumer: run.consumer, side: run.side, output: "", truncated: false, verdict: "unknown", differences: [], failed: true,
        error_code: reason instanceof ActionError ? reason.code : "actions.execution_failed" };
    });
    await stillCurrent();
    answer?.validateResult();
    const judge_truncated = answer?.kept === "truncated";
    return { cells, verdict: overall(cells), truncated: judge_truncated || cells.some(cell => cell.truncated), judge_truncated,
      ...(answer && answer.structured === undefined ? { judge_answer: answer.value } : {}) };
  }

  /**
   * A source's fields to start the form from: a catalog Skill to copy (`ref`), or the current version of the Skill one of the person's
   * own copies came from (`skill_id`), with the copy's placeholders replaced again.
   */
  async readSource(caller: ActionCallContext, input: SkillSourceReadRequest): Promise<SkillSourceFields> {
    const scopeRef = this.scopeRef(caller, input.scope);
    if (!input.ref === !input.skill_id) throw skillErrors.authored_invalid("Expected exactly one skill reference", { key: "common.error.invalid" }, { field: input.ref ? "skill_id" : "ref" });
    return this.ports.withSkills(caller, skills => {
      if (input.ref) {
        const source = skills.find(skill => isDeepStrictEqual(skill.ref, input.ref));
        if (!source) throw skillErrors.not_found("Skill version no longer current", { key: "workbench.settings-skills.the-skill-version-or-setting-changed-refresh-the" });
        source.assertCurrent();
        return { fields: skillFields(source), source: sourceOf(source), replacements: {} };
      }
      const lineage = this.own(skills, input.scope, input.skill_id!) && this.store.lineageOf(scopeRef, input.skill_id!);
      const source = lineage && skills.find(skill => sameSkill(skill, lineage.source));
      if (!lineage || !source) throw skillErrors.not_found("Skill source missing", { key: "workbench.skill-authoring.error.source-missing" });
      return { fields: withReplacements(skillFields(source), lineage.replacements), source: sourceOf(source), replacements: lineage.replacements };
    });
  }

  /** The person's view of the catalog, with each own Skill's source. Only the person's: a round's listing is metadata of installed Skills alone. */
  decorate(caller: ActionCallContext, skills: readonly CatalogSkill[], entries: SkillCatalogEntry[]): SkillCatalogEntry[] {
    if (caller.audience !== "user" || caller.skill_round) return entries;
    const lineage = new Map(this.scopes(caller).flatMap(scope => this.store.lineage(scope)).map(row => [`${row.scope_ref}\0${row.skill_id}`, row]));
    return entries.map(entry => {
      const skill = skills.find(item => isDeepStrictEqual(item.ref, entry.ref));
      if (!skill || !isOwnSkill(skill)) return entry;
      const scopeRef = skill.pack.scope === "home" || !caller.project_id || caller.project_id === PERSONAL_SPACE_PROJECT_ID ? "home" : caller.project_id;
      const row = lineage.get(`${scopeRef}\0${skill.ref.skill_id}`);
      return row ? { ...entry, based_on: { source: row.source } } : entry;
    });
  }
}

/** The judge's answer, one verdict per result; a result it said nothing readable of is `unknown`. */
function judgement(answer: TrialJudgement | undefined, count: number): Array<Pick<SkillTrialCell, "verdict" | "differences">> {
  return Array.from({ length: count }, (_unused, index) => {
    const item = answer?.results.find(value => value.index === index), verdict = item?.verdict ?? "unknown";
    const differences = item?.verdict === "differs" ? item.differences.map(value => value.trim()).filter(Boolean) : [];
    return { verdict: verdict === "differs" && !differences.length ? "unknown" : verdict, differences };
  });
}

/**
 * The model's revision, whole: a field it left out or left empty stays as it was, and nothing is cut to the form's limits (saving
 * checks them). An empty when_not_to_use clears that optional field.
 */
function revisedFields(fields: SkillFieldReply, before: SkillAuthoredFields, audienceActive: (appliesTo: unknown) => boolean): SkillAuthoredFields {
  const changed = (key: keyof SkillFieldReply) => fields[key] === before[key] ? undefined : fields[key]?.trim();
  const name = changed("name")?.replace(/\s+/gu, " ") || before.name, description = changed("description") || before.description;
  const body = changed("body")?.replace(/\r\n?/gu, "\n") || before.body, whenNot = changed("when_not_to_use") ?? before.when_not_to_use;
  const audience = changed("applies_to"), applies = audience && audienceActive(audience) ? audience : before.applies_to;
  return { name, description, applies_to: applies, body, ...(whenNot ? { when_not_to_use: whenNot } : {}), ...(before.argument_hint ? { argument_hint: before.argument_hint } : {}) };
}
