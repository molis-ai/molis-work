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
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, instructed, type InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { skillEntriesOf, type SkillAppliesTo } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { SKILL_CASE_LIMITS, SKILL_REVISE_INSTRUCTION_CHARS, skillErrors,
  type SkillAuthoredFields, type SkillFieldsProposal, type SkillCase, type SkillCaseFields, type SkillCaseListRequest, type SkillCasePutRequest, type SkillCaseRemoveRequest, type SkillCatalogEntry,
  type SkillReviseRequest, type SkillScope, type SkillSourceFields, type SkillSourceReadRequest, type SkillSourceRef, type SkillTrial, type SkillTrialCell,
  type SkillTrialConsumer, type SkillTrialRunRequest, type SkillTrialVerdict } from "@molis-ai/molis-work-contracts/services/skills";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { textModelAvailability, textModelRequired, type HostTextCommitResult, type HostTextForCommit } from "../host-complete-text.js";
import { observeHostTextUsage } from "../host-text-observation.js";
import { hostLog } from "../host-log.js";
import { SKILL_REVISE, SKILL_TRIAL, SKILL_TRIAL_JUDGE } from "./system-prompts.js";
import { isOwnSkill, skillFields, type CatalogSkill, type SkillCatalogPorts } from "./skill-catalog.js";
import { skillCases, type SkillCaseStore } from "./skill-cases.js";

export interface SkillWorkshopPorts {
  cases: SkillCaseStore;
  withSkills: SkillCatalogPorts["withSkills"];
  /** The configured text model; absent when there is none. */
  model(): HostTextForCommit | undefined;
  /** The registered instructions as the person may have changed them, with their data. */
  resolve(prompt: InstructedPrompt): string;
}

/** The entries a Skill is tried in: the Assistant and the active plugin scenes `applies_to` names. */
const consumersOf = (appliesTo: SkillAppliesTo, scenes: ReadonlyMap<string, ActiveSkillScene>): SkillTrialConsumer[] => skillEntriesOf(appliesTo, [...scenes.keys()]);
const scenesForScope = (scenes: ReadonlyMap<string, ActiveSkillScene> | undefined, scopeRef: string): ReadonlyMap<string, ActiveSkillScene> => {
  const active = scenes ?? builtinActiveSkillScenes();
  if (scopeRef !== "home") return active;
  return new Map([...active.entries()].filter(([, info]) => info.scope !== "project"));
};
const sourceOf = (skill: CatalogSkill): SkillSourceRef => ({ install_id: skill.ref.install_id, plugin_id: skill.pack.plugin_id, skill_id: skill.ref.skill_id,
  version: skill.declaration.version, name: (skill.display ?? skill.declaration).name });
const sameSkill = (skill: CatalogSkill, source: Pick<SkillSourceRef, "install_id" | "skill_id">) => skill.ref.install_id === source.install_id && skill.ref.skill_id === source.skill_id;
/** Each placeholder the person replaced, replaced again in a text that has it. */
const replaced = (text: string, replacements: Record<string, string>) =>
  Object.entries(replacements).reduce((value, [placeholder, own]) => own ? value.split(placeholder).join(own) : value, text);
const withReplacements = (fields: SkillAuthoredFields, replacements: Record<string, string>): SkillAuthoredFields =>
  ({ ...fields, body: replaced(fields.body, replacements), description: replaced(fields.description, replacements),
    ...(fields.when_not_to_use ? { when_not_to_use: replaced(fields.when_not_to_use, replacements) } : {}) });

/** A known answer as kept: trimmed, every field within its limit. Refused by name. */
function checkedCase(input: SkillCaseFields): SkillCaseFields {
  const refuse = (field: string, message: string): never => { throw skillErrors.case_invalid(message, { field }); };
  const title = input.title.trim(), task = input.task.trim(), expected = input.expected.trim(), material = input.material?.trim();
  if (!title) refuse("title", "请给已知答案起个标题");
  if (!task) refuse("task", "请写要做的事");
  if (!expected) refuse("expected", "请写你认可的结果");
  if (title.length > SKILL_CASE_LIMITS.titleChars) refuse("title", `标题限 ${SKILL_CASE_LIMITS.titleChars} 字`);
  if (task.length > SKILL_CASE_LIMITS.taskChars) refuse("task", `要做的事限 ${SKILL_CASE_LIMITS.taskChars} 字`);
  if ((material?.length ?? 0) > SKILL_CASE_LIMITS.materialChars) refuse("material", `材料限 ${SKILL_CASE_LIMITS.materialChars} 字`);
  if (expected.length > SKILL_CASE_LIMITS.expectedChars) refuse("expected", `结果限 ${SKILL_CASE_LIMITS.expectedChars} 字`);
  return { title, task, expected, ...(material ? { material } : {}) };
}

/** The form's verdict: any of its cells differs, else any is not judged, else it matches. */
const overall = (cells: readonly SkillTrialCell[]): SkillTrialVerdict => {
  const editing = cells.filter(cell => cell.side === "editing");
  return editing.some(cell => cell.verdict === "differs") ? "differs" : editing.some(cell => cell.verdict !== "match") ? "unknown" : "match";
};

/** A model's JSON answer, without a code fence it may add anyway; undefined when it is no object. */
export function parsedJson(answer: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(answer.trim().replace(/^```(?:json)?\s*/u, "").replace(/\s*```$/u, ""));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

export class SkillWorkshop {
  constructor(private readonly ports: SkillWorkshopPorts, private readonly home: string) {}

  private get store() { return this.ports.cases; }

  /** The scopes a call sees: the global personal layer (`home`), plus its project when it is a real project (R22: personal space has no project layer). */
  private scopes(caller: ActionCallContext): string[] {
    return caller.project_id && caller.project_id !== PERSONAL_SPACE_PROJECT_ID ? ["home", caller.project_id] : ["home"];
  }

  private scopeRef(caller: ActionCallContext, scope: SkillScope): string {
    if (scope === "home") return "home";
    if (caller.project_id === PERSONAL_SPACE_PROJECT_ID) {
      throw skillErrors.authored_invalid("在个人空间写的技能每个项目都能用，这里没有「只在这个项目」", { field: "scope" });
    }
    if (!caller.project_id) throw skillErrors.scope_mismatch("需要当前项目才能写项目里的技能");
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
    if (!skill) throw skillErrors.authored_unknown("这个范围里没有你写的这个技能");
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
      try { skill.assertCurrent(); } catch { throw skillErrors.authored_unknown("这个技能已经不在了，已知答案没有记下"); }
    });
    if (result === "missing") throw skillErrors.case_invalid("这个技能没有这个已知答案", { field: "case_id" });
    return result;
  }

  async removeCase(caller: ActionExecutionContext, input: SkillCaseRemoveRequest): Promise<{ case_id: string }> {
    const { owner } = await this.ownCases(caller, input.scope, input.skill_id);
    await caller.beforeEffect();
    if (!this.store.removeCase(owner, input.case_id)) throw skillErrors.case_invalid("这个技能没有这个已知答案", { field: "case_id" });
    return { case_id: input.case_id };
  }

  /** Trying and 「告诉助理怎么改」 are offered only while a text model is set up; otherwise they say where to set one up. */
  modelAvailability(purpose: string) { return textModelAvailability(() => this.ports.model(), purpose); }

  private model(purpose: string): HostTextForCommit {
    const model = this.ports.model();
    if (!model) throw textModelRequired(purpose);
    return model;
  }

  /**
   * 「告诉助理怎么改」: the model rewrites the form's fields by one sentence; they go back to the form whole, and nothing is saved. An
   * answer that came back is kept (decision 70, D-34): one that is not the fields as JSON leaves the form as it was and comes back as
   * `answer`, marked `json_invalid`. Only a cancel or a withdrawn model connection (C-09) ends it without an answer.
   */
  async revise(caller: ActionExecutionContext, input: SkillReviseRequest): Promise<SkillFieldsProposal> {
    const scopeRef = this.scopeRef(caller, input.scope), asked = input.instruction.trim();
    if (!asked || asked.length > SKILL_REVISE_INSTRUCTION_CHARS) throw skillErrors.authored_invalid(`请用 1～${SKILL_REVISE_INSTRUCTION_CHARS} 字说怎么改`, { field: "instruction" });
    const scopeScenes = await this.ports.withSkills(caller, (_skills, scenes) => scenesForScope(scenes, scopeRef));
    const complete = this.model("改技能"), authority = { signal: caller.signal, beforeDispatch: caller.beforeEffect,
      onReceipt: observeHostTextUsage(this.home, caller, SKILL_REVISE.prompt_id) };
    await authority.beforeDispatch();
    const data = fencedMaterials({ skill: input.fields, instruction: asked }, randomBytes(8).toString("hex"));
    const answer = await complete(this.ports.resolve(instructed(SKILL_REVISE, data)), authority);
    await caller.beforeEffect();
    answer.validateResult();
    return revisedFields(answer.value, input.fields, appliesTo => skillAudienceActive(appliesTo, scopeScenes));
  }

  /**
   * Tries one known answer against the form: each entry the form applies to, with the Skill in effect (or the copy's source) beside
   * it, then one judge call over the results that arrived. Nothing is stored; the results come back whole. A cell whose call failed
   * or ran out of time is marked `failed` with its error code and the others are kept; when the judge call fails, the results come
   * back unjudged (`unknown`). Only when no cell answered does the try fail. A cancel or a withdrawn authority or model connection
   * (C-09) still ends the whole try with nothing.
   */
  async runTrial(caller: ActionExecutionContext, input: SkillTrialRunRequest): Promise<SkillTrial> {
    const scopeRef = this.scopeRef(caller, input.scope), known = checkedCase(input.case), fields = input.fields;
    if (!fields.body.trim()) throw skillErrors.authored_invalid("请先写怎么做，再试用", { field: "body" });
    const { live, scopeScenes } = await this.ports.withSkills(caller, (skills, scenes) => ({
      live: input.skill_id ? this.own(skills, input.scope, input.skill_id) ?? null : input.source ? skills.find(skill => sameSkill(skill, input.source!)) ?? null : undefined,
      scopeScenes: scenesForScope(scenes, scopeRef) }));
    if (live === null) throw input.skill_id ? skillErrors.authored_unknown("这个范围里没有你写的这个技能") : skillErrors.not_found("原来的技能已经不在了");
    if (!skillAudienceActive(fields.applies_to, scopeScenes)) throw skillErrors.authored_invalid("「给谁用」所选的场景当前不可用，请改选其他对象再试用", { field: "applies_to" });
    const complete = this.model("试用技能"), authority = { signal: caller.signal, beforeDispatch: caller.beforeEffect };
    const sides: Array<{ side: SkillTrialCell["side"]; fields: SkillAuthoredFields }> = [...live ? [{ side: "live" as const, fields: skillFields(live) }] : [], { side: "editing", fields }];
    const runs = consumersOf(fields.applies_to, scopeScenes).flatMap(consumer => sides.map(side => ({ consumer, ...side })));
    // Each request owns its trial scope, even if another cell fails first.
    const tryOne = (prompt: InstructedPrompt, beforeDispatch = authority.beforeDispatch) => withObservationSource("trial", () =>
      complete(this.ports.resolve(prompt), { ...authority, beforeDispatch, onReceipt: observeHostTextUsage(this.home, caller, prompt.instruction.prompt_id) }));
    await authority.beforeDispatch();
    // Every cell is waited for on its own: one that fails or runs out of time does not lose the others' results, which are paid for.
    const settled = await Promise.allSettled(runs.map(run => {
      const data = fencedMaterials({ role: roleOf(run.consumer, scopeScenes), skill: { name: run.fields.name, body: run.fields.body }, task: known.task, ...(known.material ? { material: known.material } : {}) },
        randomBytes(8).toString("hex"));
      return tryOne(instructed(SKILL_TRIAL, data));
    }));
    const outputs = settled.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const failures = settled.flatMap(result => result.status === "rejected" ? [result.reason as unknown] : []);
    // C-09: a cancel, or a withdrawn authority or model connection, ends the whole try with nothing, whatever cells arrived.
    const stillCurrent = async () => {
      if (caller.signal?.aborted) throw caller.signal.reason;
      await authority.beforeDispatch();
      for (const result of outputs) result.validateResult();
      for (const failure of failures) (failure as { validateResult?: () => void } | undefined)?.validateResult?.();
    };
    await stillCurrent();
    if (!outputs.length) throw failures[0];
    for (const failure of failures) hostLog.warn("skills", "trial_cell_failed", failure);
    // The judge sees only the results that arrived, numbered in that order.
    const arrived = settled.flatMap((result, index) => result.status === "fulfilled" ? [{ index, output: result.value.value.trim() }] : []);
    const data = fencedMaterials({ expected: known.expected, results: arrived.map(({ output }, index) => ({ index, output })) }, randomBytes(8).toString("hex"));
    let judged: Array<Pick<SkillTrialCell, "verdict" | "differences">>, answer: HostTextCommitResult | undefined;
    try {
      answer = await tryOne(instructed(SKILL_TRIAL_JUDGE, data), stillCurrent);
      judged = judgement(answer.value, arrived.length);
    } catch (error) {
      // The results arrived and are paid for: a judge that failed or ran out of time leaves them unjudged. A cancel or a withdrawal
      // is checked below and still ends the try without them.
      if (caller.signal?.aborted) throw error;
      hostLog.warn("skills", "trial_judge_failed", error);
      judged = arrived.map(() => ({ verdict: "unknown" as const, differences: [] }));
    }
    const cells = runs.map((run, index): SkillTrialCell => {
      const at = arrived.findIndex(item => item.index === index), result = settled[index]!;
      if (at >= 0) return { consumer: run.consumer, side: run.side, output: arrived[at]!.output, ...judged[at]! };
      const reason = result.status === "rejected" ? result.reason as unknown : undefined;
      return { consumer: run.consumer, side: run.side, output: "", verdict: "unknown", differences: [], failed: true,
        error_code: reason instanceof ActionError ? reason.code : "actions.execution_failed" };
    });
    await caller.beforeEffect();
    await stillCurrent();
    answer?.validateResult();
    return { cells, verdict: overall(cells) };
  }

  /**
   * A source's fields to start the form from: a catalog Skill to copy (`ref`), or the current version of the Skill one of the person's
   * own copies came from (`skill_id`), with the copy's placeholders replaced again.
   */
  async readSource(caller: ActionCallContext, input: SkillSourceReadRequest): Promise<SkillSourceFields> {
    const scopeRef = this.scopeRef(caller, input.scope);
    if (!input.ref === !input.skill_id) throw skillErrors.authored_invalid("请只给一个要读的技能", { field: input.ref ? "skill_id" : "ref" });
    return this.ports.withSkills(caller, skills => {
      if (input.ref) {
        const source = skills.find(skill => isDeepStrictEqual(skill.ref, input.ref));
        if (!source) throw skillErrors.not_found("这个技能已经不是目录里的当前版本，请刷新后再试");
        source.assertCurrent();
        return { fields: skillFields(source), source: sourceOf(source), replacements: {} };
      }
      const lineage = this.own(skills, input.scope, input.skill_id!) && this.store.lineageOf(scopeRef, input.skill_id!);
      const source = lineage && skills.find(skill => sameSkill(skill, lineage.source));
      if (!lineage || !source) throw skillErrors.not_found("这个技能的来源已经不在了");
      return { fields: withReplacements(skillFields(source), lineage.replacements), source: sourceOf(source), replacements: lineage.replacements };
    });
  }

  async dismissSource(caller: ActionExecutionContext, scope: SkillScope, skillId: string, version: number): Promise<{ skill_id: string; seen_version: number }> {
    const scopeRef = this.scopeRef(caller, scope);
    await caller.beforeEffect();
    const seen = this.store.dismiss(scopeRef, skillId, version);
    if (seen === "missing") throw skillErrors.authored_unknown("这个技能不是从别的技能改来的");
    return { skill_id: skillId, seen_version: seen };
  }

  /** The person's view of the catalog, with each own Skill's source and its newer version. Only the person's: a round's listing is metadata of installed Skills alone. */
  decorate(caller: ActionCallContext, skills: readonly CatalogSkill[], entries: SkillCatalogEntry[]): SkillCatalogEntry[] {
    if (caller.audience !== "user" || caller.skill_round) return entries;
    const lineage = new Map(this.scopes(caller).flatMap(scope => this.store.lineage(scope)).map(row => [`${row.scope_ref}\0${row.skill_id}`, row]));
    return entries.map(entry => {
      const skill = skills.find(item => isDeepStrictEqual(item.ref, entry.ref));
      if (!skill || !isOwnSkill(skill)) return entry;
      const scopeRef = skill.pack.scope === "home" || !caller.project_id || caller.project_id === PERSONAL_SPACE_PROJECT_ID ? "home" : caller.project_id;
      const row = lineage.get(`${scopeRef}\0${skill.ref.skill_id}`), source = row && skills.find(item => sameSkill(item, row.source));
      const newer = source && source.declaration.version > Math.max(row!.source.version, row!.seen_version) ? source.declaration.version : undefined;
      return row ? { ...entry, based_on: { source: row.source, ...(newer ? { newer_version: newer } : {}) } } : entry;
    });
  }
}

/** The entries' roles in a try, as each one works: the same words the trial instruction names. */
const ASSISTANT_ROLE = "助理：替用户处理日常工作的助手，面对的是用户本人，产出可以直接交给用户的结果（文字、清单、表格、草稿）。";
/** A plugin scene's entry works as the plugin that declares it says it does: its name and summary. */
const roleOf = (consumer: SkillTrialConsumer, scenes: ReadonlyMap<string, ActiveSkillScene>): string => {
  if (consumer === "assistant") return ASSISTANT_ROLE;
  const plugin = scenes.get(consumer);
  return plugin ? (plugin.summary ? `${plugin.name}：${plugin.summary}` : plugin.name) : consumer;
};

/** The judge's answer, one verdict per result; a result it said nothing readable of is `unknown`. */
function judgement(answer: string, count: number): Array<Pick<SkillTrialCell, "verdict" | "differences">> {
  const parsed = parsedJson(answer), items = Array.isArray(parsed?.results) ? parsed.results as unknown[] : [];
  return Array.from({ length: count }, (_unused, index) => {
    const item = items.find(value => (value as { index?: unknown })?.index === index) as { verdict?: unknown; differences?: unknown } | undefined;
    const verdict = item?.verdict === "match" || item?.verdict === "differs" ? item.verdict : "unknown";
    const differences = verdict === "differs" && Array.isArray(item?.differences)
      ? (item.differences as unknown[]).filter((value): value is string => typeof value === "string" && !!value.trim()).map(value => value.trim()) : [];
    return { verdict: verdict === "differs" && !differences.length ? "unknown" : verdict, differences };
  });
}

/**
 * The model's revision, whole: a field it left out or left empty stays as it was, and nothing is cut to the form's limits (saving
 * checks them). An answer that is not the fields as JSON changes no field and is handed back as it came (`json_invalid`).
 */
function revisedFields(answer: string, before: SkillAuthoredFields, audienceActive: (appliesTo: unknown) => boolean): SkillFieldsProposal {
  const parsed = parsedJson(answer);
  const text = (key: keyof SkillAuthoredFields) => typeof parsed?.[key] === "string" ? (parsed[key] as string).trim() : undefined;
  const keys = ["name", "description", "when_not_to_use", "applies_to", "body"] as const;
  if (!keys.some(key => text(key) !== undefined)) return { ...before, json_invalid: true, answer: answer.trim() };
  const name = (text("name") || before.name).replace(/\s+/gu, " "), description = text("description") || before.description;
  const body = (text("body") || before.body).replace(/\r\n?/gu, "\n");
  const whenNot = text("when_not_to_use") ?? before.when_not_to_use ?? "";
  const applies = audienceActive(text("applies_to")) ? text("applies_to") as SkillAppliesTo : before.applies_to;
  return { name, description, applies_to: applies, body, ...(whenNot ? { when_not_to_use: whenNot } : {}), ...(before.argument_hint ? { argument_hint: before.argument_hint } : {}) };
}
