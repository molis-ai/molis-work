import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ActionError, bindActionHandler, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineKitReportAction } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { fencedMaterials, type OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { skillEntriesOf, type SkillAppliesTo } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { ObservationRecorder, ObservationSkillStage, ObservationSubject } from "@molis-ai/molis-work-contracts/services/observation";
import {
  SKILL_AUTHORED_PLUGIN_UUIDS,
  SKILLS_PROVIDER_ID,
  SKILLS_READ_PERMISSION,
  skillAuthoringActions,
  skillCatalogActions,
  skillErrors,
  skillWorkshopActions,
  type SkillAuthoredFields,
  type SkillAvailability,
  type SkillCase,
  type SkillCaseFields,
  type SkillCaseListRequest,
  type SkillCasePutRequest,
  type SkillCaseRemoveRequest,
  type SkillCatalogEntry,
  type SkillFieldsProposal,
  type SkillReviseRequest,
  type SkillScope,
  type SkillSourceFields,
  type SkillSourceReadRequest,
  type SkillSourceRef,
  type SkillTrial,
  type SkillTrialCell,
  type SkillTrialConsumer,
  type SkillTrialRunRequest,
  type SkillTrialVerdict,
  type SkillWorkshopFields,
} from "@molis-ai/molis-work-contracts/services/skills";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { skillRefKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { matchLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { withObservationSource, withToolAttempt } from "@molis-ai/molis-work-service-observation";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { hostTextForCommit, textModelAvailability, textModelRequired, type HostCompleteText, type HostTextCommitResult, type HostTextRequestOptions } from "../host-complete-text.js";
import { hostLog, activeLocale } from "@molis-ai/molis-work-host-base";
import { observeHostTextUsage } from "../host-complete-text.js";
import { exportablePackage, hasPackage } from "../installed-release.js";
import { activeSkillScenePlugins, builtinActiveSkillScenes, skillAudienceActive, type ActiveSkillScene } from "../plugin-scenes.js";
import { liveObservation } from "../observation-live.js";
import { pluginReachesPersonalSpace } from "../personal-space.js";
import { PluginPackageStore } from "../plugin-package-store.js";
import type { ProjectPluginHost } from "../project-plugin-ports.js";
import { scopeInstallations, scopeInstallationsFor } from "../scope-installations.js";
import { nativeSkill } from "../character-import-discovery.js";
import { directoryWordResolver } from "../ui-text-provider.js";
import { DEFAULT_WEB_LOCALE } from "../web-locale.js";
import type { AgentDefinitions } from "./agent-definitions.js";
import { skillDisplayWords } from "./display-words.js";
import { HOST_METHOD_OWNERS, hostMethodInstallId, systemPackInstallId, systemSkillPacks, type SystemSkillPack } from "./host-methods.js";
import { homeAgentDefinitions, materialPrompt, promptRequest } from "./instructions.js";
import { categoryAvailability, homeCategoryAccounts, isOwnSkill, SkillCatalog, skillFields, type CatalogSkill, type CategoryAccounts, type SkillCatalogPorts } from "./skill-catalog.js";
import { skillCases, type SkillCaseStore } from "./skill-settings.js";
import { SKILL_REVISE, SKILL_TRIAL, SKILL_TRIAL_JUDGE, TRIAL_ASSISTANT } from "./system-prompts.js";

// ── Skill field reply schema (drafting & revising) ───────────────────────────

/** Both drafting and revising can propose just part of the form. Saving checks the form's limits. */
export type SkillFieldReply = Partial<Omit<SkillAuthoredFields, "argument_hint">>;
const fieldTextSchema = { type: "string" } as const;
const fieldProperties = { name: fieldTextSchema, description: fieldTextSchema, when_not_to_use: fieldTextSchema, applies_to: fieldTextSchema, body: fieldTextSchema } satisfies Record<keyof SkillFieldReply, typeof fieldTextSchema>;
const fieldsSchema = (atLeastOne: string[]) => ({ type: "object", properties: fieldProperties, anyOf: atLeastOne.map(key => ({ required: [key] })) }) as const;
export const SKILL_DRAFT_OUTPUT = { name: "skill_draft", schema: fieldsSchema(["name", "description", "body"]) };
export const SKILL_REVISE_OUTPUT = { name: "skill_revise", schema: fieldsSchema(Object.keys(fieldProperties)) };

// ── Skill round stage observation records ────────────────────────────────────

/** R8: Match `SkillCatalog`'s `ROUNDS_KEPT = 512` bound so aborted pre-start round listings never grow unboundedly. */
const MAX_PENDING_OFFERED = 512;
const pendingOffered = new Map<string, Map<string, SkillSelection>>();
const activeToolAttempt = new AsyncLocalStorage<{ readonly run_id: string; readonly tool_call_id: string }>();

const pendingKey = (home: string, callId: string): string => `${resolve(home)}\0${callId}`;

/** Wraps `withToolAttempt` so `recordSkillStage` can tell a running round's tool call from pre-start role-skill assembly. */
export function withSkillToolAttempt<T>(attempt: { readonly run_id: string; readonly tool_call_id: string }, run: () => Promise<T>): Promise<T> {
  return withToolAttempt(attempt, () => activeToolAttempt.run(attempt, run));
}

/**
 * One stage of a running round's Skills, as a work record (63-1). Pre-start `offered` listings (before `run_id` exists) wait under the
 * round's `call_id` until `observeRun` starts and stamps the round's `run_id`, so `group_by: "run" | "role" | "prompt"` never drops them.
 */
export function recordSkillStage(home: string, caller: ActionCallContext, stage: ObservationSkillStage, refs: readonly SkillSelection[], runId?: string): void {
  if (!refs.length) return;
  if (stage === "offered" && !runId && !activeToolAttempt.getStore() && caller.skill_round?.assembled !== undefined && caller.call_id) {
    const key = pendingKey(home, caller.call_id);
    let held = pendingOffered.get(key);
    if (!held) {
      if (pendingOffered.size >= MAX_PENDING_OFFERED) pendingOffered.delete(pendingOffered.keys().next().value!);
      pendingOffered.set(key, held = new Map());
    }
    for (const ref of refs) held.set(skillRefKey(ref), ref);
    return;
  }
  liveObservation(home)?.sink("agent").bind(caller).record({ fact: "agent.skill", stage, outcome: stage === "rejected_over_limit" ? "refused" : "succeeded",
    ...(runId ? { work: { run_id: runId } } : {}),
    subjects: refs.map(ref => ({ kind: "skill", id: skillRefKey(ref) })), detail: { count: refs.length, ...(stage === "offered" ? {} : { picked: "auto" }) },
    ...(stage === "effective" ? { evidence: [{ role: "body", ref: { kind: "missing", reason: "by_rule" } }] } : {}) });
}

/** Flush pre-start `offered` Skills once the round has a `run_id`, binding them to the round's run and session subjects. */
export function flushPendingOfferedSkills(home: string, callId: string, runId: string, recorder: ObservationRecorder, sessionSubjects: readonly ObservationSubject[] = []): void {
  const key = pendingKey(home, callId);
  const held = pendingOffered.get(key);
  if (!held || !held.size) return;
  pendingOffered.delete(key);
  const ids = [...held.keys()];
  recorder.record({
    fact: "agent.skill",
    stage: "offered",
    outcome: "succeeded",
    work: { run_id: runId },
    subjects: [...sessionSubjects, ...ids.map(id => ({ kind: "skill", id }))],
    detail: { count: ids.length },
  });
}

// ── Skill Workshop (cases, trial, revision & source lineage) ─────────────────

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

const consumersOf = (appliesTo: SkillAppliesTo, scenes: ReadonlyMap<string, ActiveSkillScene>): SkillTrialConsumer[] => skillEntriesOf(appliesTo, [...scenes.keys()]);
const scenesForScope = (scenes: ReadonlyMap<string, ActiveSkillScene> | undefined, scopeRef: string): ReadonlyMap<string, ActiveSkillScene> => {
  const active = scenes ?? builtinActiveSkillScenes();
  return scopeRef !== "home" ? active : new Map([...active.entries()].filter(([, info]) => info.scope !== "project"));
};
const sourceOf = (skill: CatalogSkill): SkillSourceRef => ({ install_id: skill.ref.install_id, plugin_id: skill.pack.plugin_id, skill_id: skill.ref.skill_id,
  name: (skill.display ?? skill.declaration).name });
const sameSkill = (skill: CatalogSkill, source: Pick<SkillSourceRef, "install_id" | "skill_id">) => skill.ref.install_id === source.install_id && skill.ref.skill_id === source.skill_id;
const replaced = (text: string, replacements: Record<string, string>) =>
  Object.entries(replacements).reduce((value, [placeholder, own]) => own ? value.split(placeholder).join(own) : value, text);
const withReplacements = (fields: SkillAuthoredFields, replacements: Record<string, string>): SkillAuthoredFields =>
  ({ ...fields, body: replaced(fields.body, replacements), description: replaced(fields.description, replacements),
    ...(fields.when_not_to_use ? { when_not_to_use: replaced(fields.when_not_to_use, replacements) } : {}) });

function workshopFields(input: SkillWorkshopFields, saved?: CatalogSkill): SkillAuthoredFields {
  if (typeof input.body === "string") return { ...input, body: input.body };
  if (!saved || !isOwnSkill(saved) || saved.ref.skill_id !== input.body.skill_id) throw skillErrors.authored_unknown("Authored skill missing in this scope", { key: "workbench.skill-authoring.error.not-found" });
  const body = skillFields(saved).body;
  if (createHash("sha256").update(body).digest("hex") !== input.body.sha256) {
    throw skillErrors.authored_invalid("Skill body changed", { key: "workbench.skill-authoring.error.body-changed" }, { field: "body" });
  }
  return { ...input, body };
}

function checkedCase(input: SkillCaseFields): SkillCaseFields {
  const title = input.title.trim(), task = input.task.trim(), expected = input.expected.trim(), material = input.material?.trim();
  if (!title) throw skillErrors.case_invalid("Missing skill case title", { key: "workbench.skill-authoring.error.case-title" }, { field: "title" });
  if (!task) throw skillErrors.case_invalid("Missing skill case task", { key: "workbench.skill-authoring.error.case-task" }, { field: "task" });
  if (!expected) throw skillErrors.case_invalid("Missing skill case expected", { key: "workbench.skill-authoring.error.case-expected" }, { field: "expected" });
  return { title, task, expected, ...(material ? { material } : {}) };
}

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

  private own(skills: readonly CatalogSkill[], scope: SkillScope, skillId: string): CatalogSkill | undefined {
    return skills.find(skill => isOwnSkill(skill) && skill.pack.scope === scope && skill.ref.skill_id === skillId);
  }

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

  modelAvailability() { return textModelAvailability(() => this.ports.model()); }

  private model(): SkillModel {
    const model = this.ports.model();
    if (!model) throw textModelRequired();
    return model;
  }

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
    await caller.beforeEffect();
    answer.validateResult();
    const truncated = answer.kept === "truncated";
    if (answer.structured === undefined) return { ...fields, truncated, json_invalid: true, answer: answer.value };
    return { ...revisedFields(answer.structured as SkillFieldReply, fields, appliesTo => skillAudienceActive(appliesTo, scopeScenes)), truncated };
  }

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
    const tryOne = (prompt: OwnedPrompt, data: Readonly<Record<string, unknown>>, options?: Pick<HostTextRequestOptions, "structured" | "beforeDispatch">, duty?: OwnedPrompt) =>
      withObservationSource("trial", () => complete(prompt, data, { ...authority, ...options, onReceipt: observeHostTextUsage(this.home, caller, prompt.prompt_id) }, duty));
    await authority.beforeDispatch();
    const settled = await Promise.allSettled(runs.map(run => {
      const duty = run.consumer === "assistant" ? TRIAL_ASSISTANT : undefined;
      const role = duty?.body ?? scopeScenes.get(run.consumer)?.summary;
      const data = { ...(role ? { role } : {}), skill: { name: run.fields.name, body: run.fields.body }, task: known.task, ...(known.material ? { material: known.material } : {}) };
      return tryOne(SKILL_TRIAL, data, undefined, duty);
    }));
    const outputs = settled.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const failures = settled.flatMap(result => result.status === "rejected" ? [result.reason as unknown] : []);
    const stillCurrent = async () => {
      if (caller.signal?.aborted) throw caller.signal.reason;
      await caller.beforeEffect();
      for (const result of outputs) result.validateResult();
      for (const failure of failures) (failure as { validateResult?: () => void } | undefined)?.validateResult?.();
    };
    await stillCurrent();
    if (!outputs.length) throw failures[0];
    for (const failure of failures) hostLog.warn("skills", "trial_cell_failed", failure);
    const arrived = settled.flatMap((result, index) => result.status === "fulfilled"
      ? [{ index, output: result.value.value.trim(), truncated: result.value.kept === "truncated" }] : []);
    const data = { expected: known.expected, results: arrived.map(({ output }, index) => ({ index, output })) };
    let judged: Array<Pick<SkillTrialCell, "verdict" | "differences">>, answer: HostTextCommitResult | undefined;
    try {
      answer = await tryOne(SKILL_TRIAL_JUDGE, data, { beforeDispatch: stillCurrent, structured: { name: "skill_trial_judge", schema: TRIAL_JUDGEMENT_SCHEMA } });
      judged = judgement(answer.structured as TrialJudgement | undefined, arrived.length);
    } catch (error) {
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

function judgement(answer: TrialJudgement | undefined, count: number): Array<Pick<SkillTrialCell, "verdict" | "differences">> {
  return Array.from({ length: count }, (_unused, index) => {
    const item = answer?.results.find(value => value.index === index), verdict = item?.verdict ?? "unknown";
    const differences = item?.verdict === "differs" ? item.differences.map(value => value.trim()).filter(Boolean) : [];
    return { verdict: verdict === "differs" && !differences.length ? "unknown" : verdict, differences };
  });
}

function revisedFields(fields: SkillFieldReply, before: SkillAuthoredFields, audienceActive: (appliesTo: unknown) => boolean): SkillAuthoredFields {
  const changed = (key: keyof SkillFieldReply) => fields[key] === before[key] ? undefined : fields[key]?.trim();
  const name = changed("name")?.replace(/\s+/gu, " ") || before.name, description = changed("description") || before.description;
  const body = changed("body")?.replace(/\r\n?/gu, "\n") || before.body, whenNot = changed("when_not_to_use") ?? before.when_not_to_use;
  const audience = changed("applies_to"), applies = audience && audienceActive(audience) ? audience : before.applies_to;
  return { name, description, applies_to: applies, body, ...(whenNot ? { when_not_to_use: whenNot } : {}), ...(before.argument_hint ? { argument_hint: before.argument_hint } : {}) };
}

// ── Skill Catalog provider & host wiring ─────────────────────────────────────

/** The catalog's Skills as AI kit entries (specs/capability-pack/contract-design.md §4.8): only this provider reports Skills. */
const skillsKitReport = defineKitReportAction("skills.kit.report", "技能的能力包条目", [SKILLS_READ_PERMISSION], { title_text: { key: "workbench.kit-report.skills.title" } });

export function skillCatalogProvider(ports: SkillCatalogPorts, workshop?: SkillWorkshop): ActionProviderRegistration {
  const catalog = new SkillCatalog(workshop ? { ...ports, decorate: (caller, skills, entries) => workshop.decorate(caller, skills, entries) } : ports);
  return { provider: { provider_id: SKILLS_PROVIDER_ID, title: "技能", title_text: { owner: "workbench", key: "workbench.provider.skills" }, kind: "system" },
    definitions: [...Object.values(skillCatalogActions), skillAuthoringActions.read, skillsKitReport, ...workshop ? Object.values(skillWorkshopActions) : []], handlers: [
      bindActionHandler(skillAuthoringActions.read, (input, caller) => catalog.readSource(caller, input.ref)),
      bindActionHandler(skillsKitReport, (_input, caller) => catalog.kitReport(caller)),
      bindActionHandler(skillCatalogActions.list, (input, caller) => catalog.list(caller, input)),
      bindActionHandler(skillCatalogActions.readBodies, (input, caller) => catalog.readBodies(caller, input.refs)),
      bindActionHandler(skillCatalogActions.readResource, (input, caller) => catalog.readResource(caller, input.ref, input.path)),
      bindActionHandler(skillCatalogActions.setState, (input, caller) => catalog.setState(caller, input)),
      ...workshop ? workshopHandlers(workshop) : [],
    ] };
}

function workshopHandlers(workshop: SkillWorkshop): ActionHandlerBinding[] {
  return [
    bindActionHandler(skillWorkshopActions.listCases, (input, caller) => workshop.listCases(caller, input)),
    bindActionHandler(skillWorkshopActions.putCase, (input, caller) => workshop.putCase(caller, input)),
    bindActionHandler(skillWorkshopActions.removeCase, (input, caller) => workshop.removeCase(caller, input)),
    { ...bindActionHandler(skillWorkshopActions.revise, (input, caller) => workshop.revise(caller, input)), availability: () => workshop.modelAvailability() },
    { ...bindActionHandler(skillWorkshopActions.runTrial, (input, caller) => workshop.runTrial(caller, input)), observation_source: "trial" as const,
      availability: () => workshop.modelAvailability() },
    bindActionHandler(skillWorkshopActions.readSource, (input, caller) => workshop.readSource(caller, input)),
  ];
}

/** A system pack's name and what it is, in the caller's language: its own words, as an installed package's are read. */
export function systemSkillPackWords(pack: SystemSkillPack, callerLocale?: string): { name: string; summary?: string } {
  const { manifest, localePacks: reader } = pack;
  const locale = matchLocale(callerLocale ?? activeLocale(), manifest.ui.locales?.available ?? [], reader?.default ?? DEFAULT_WEB_LOCALE);
  return pluginNameWords(manifest, reader ? directoryWordResolver(reader, locale) : undefined);
}

/**
 * The catalog over this Home, with the known answers, tries and sources of Skills; it reads existing owners once per call: installations,
 * verified packages, declarations, and scoped settings.
 */
export function skillCatalogProviderFor(home: string, source: ProjectPluginHost, systemSkillsDirectory?: string, completion?: HostCompleteText | null) {
  const definitions = homeAgentDefinitions(home);
  const ports = skillCatalogPorts(home, source, definitions, scopeInstallations, true, systemSkillsDirectory);
  const workshop = new SkillWorkshop({ cases: definitions.skillCases, withSkills: ports.withSkills, model: () => skillModel(home, completion) }, home);
  return skillCatalogProvider(ports, workshop);
}

/** Active plugin scenes registered in the caller's scope (`projectId` non-null for project + Home, `null` for Home only). */
export async function activeScopeSkillScenes(source: ProjectPluginHost, projectId: string | null | undefined, locale?: string): Promise<ReadonlyMap<string, ActiveSkillScene>> {
  const open = projectId ? source.host.projects().some(project => project.project_id === projectId) : false;
  const { installations } = await scopeInstallationsFor(source, open ? projectId : null);
  return activeSkillScenePlugins(installations, locale);
}

export function observedSkillCatalog(home: string, source: ProjectPluginHost, definitions: AgentDefinitions, installations: Awaited<ReturnType<typeof scopeInstallations>>) {
  return new SkillCatalog(skillCatalogPorts(home, source, definitions, async () => installations, false));
}

function skillCatalogPorts(home: string, source: ProjectPluginHost, definitions: AgentDefinitions, list: typeof scopeInstallations, prepare: boolean,
  systemSkillsDirectory?: string): SkillCatalogPorts {
  const packages = new PluginPackageStore(home);
  const systemPacks = () => prepare ? systemSkillPacks(systemSkillsDirectory) : [];
  const withSkills: SkillCatalogPorts["withSkills"] = async (caller, use, view) => {
    const listed = await list(source, caller), { reference } = listed;
    const installations = pluginReachesPersonalSpace(source.localHost?.permissions?.service, caller, "skills.catalog.list")
      ? listed.installations : listed.installations.filter(row => row.scope !== "home");
    const directory = await source.host.inspectActions(caller, reference, prepare);
    const activeScenes = activeSkillScenePlugins(installations, caller.locale);
    const declaresCategories = installations.some(({ manifest }) => manifest?.methods?.some(method => method.connector_categories?.length))
      || systemPacks().some(pack => pack.manifest.methods?.some(method => method.connector_categories?.length));
    const accounts: CategoryAccounts = declaresCategories ? await homeCategoryAccounts(home) : new Map();
    const categoryFacts = (declared: readonly string[] | undefined) => declared?.length
      ? { category_accounts: new Map(declared.map(category => [category, accounts.get(category) ?? []])) as CategoryAccounts } : {};
    const result: CatalogSkill[] = [];
    for (const { record, manifest, scope, kitEnabled, recoveryCode, readLocalePacks, assertCurrent: assertInstallation } of installations) {
      if (!manifest?.methods?.length) continue;
      const enabled = view === "display" ? kitEnabled : record.state === "running";
      let availability: SkillAvailability = { available: true };
      if (recoveryCode) availability = { available: false, reason: "resource_invalid" };
      else if (!enabled) availability = { available: false, reason: "plugin_disabled" };
      const missing = manifest.requires?.find(required => !required.optional && !directory.some(action => action.capability_id === required.capability_id && action.availability.available));
      if (availability.available && missing) availability = { available: false, reason: "requires_unmet", detail: missing.reason };
      const registered = definitions.installation(record.plugin_id, record.install_id);
      let bodies = registered?.methods ?? [];
      const packaged = hasPackage(record);
      const authoredHere = record.plugin_id === SKILL_AUTHORED_PLUGIN_UUIDS[scope];
      let authoredAt: string | undefined;
      let reader = packaged ? null : readLocalePacks();
      if (packaged) {
        try {
          const { packaged: kept, publishedAt } = packages.installed(record);
          if (authoredHere) authoredAt = publishedAt;
          if (pluginManifestDigest(kept.manifest) === record.manifest_digest) reader = kept.localePacks ?? null;
          bodies = (kept.agentBodies ?? []).map(body => ({
            skill_id: body.entry_id, name: body.name, summary: body.purpose, tools: [], body: body.body,
          }));
        } catch { availability = { available: false, reason: "resource_invalid" }; bodies = []; }
      }
      const locale = matchLocale(caller.locale ?? activeLocale(), manifest.ui.locales?.available ?? [], reader?.default ?? DEFAULT_WEB_LOCALE);
      const title = pluginNameWords(manifest, reader ? directoryWordResolver(reader, locale) : undefined).name;
      for (const declaration of manifest.methods) {
        const method = bodies.find(value => value.skill_id === declaration.skill_id);
        const body = method?.body;
        let available = availability;
        if (available.available && body === undefined) available = { available: false, reason: "resource_invalid" };
        if (available.available && declaration.connector_categories?.length) available = categoryAvailability(declaration.connector_categories, accounts) ?? available;
        if (available.available && declaration.native_only_reason) available = { available: false, reason: "native_only", detail: declaration.native_only_reason };
        if (available.available && nativeSkill(body ?? "", (declaration.resources ?? []).map(resource => ({ path: resource.path,
          script: resource.role === "script", binary: !/^(text\/|application\/(json|xml)|image\/svg)/.test(resource.media_type) })))) available = { available: false, reason: "native_only" };
        const display = skillDisplayWords(declaration, reader, locale);
        const own = authoredHere && packaged;
        result.push({ declaration, display, exportable: exportablePackage(record, manifest), body: body ?? "", availability: available, ...(own ? { default_state: "auto" as const } : {}),
          ...categoryFacts(declaration.connector_categories),
          ref: { source: { kind: "plugin", plugin_id: record.plugin_id }, skill_id: declaration.skill_id, install_id: record.install_id },
          pack: { plugin_id: record.plugin_id, title, publisher_label: manifest.publisher?.publisher_id ?? "",
            ...(authoredHere ? { authored_here: true } : {}), scope }, ...(authoredAt && method ? { authoredAt } : {}),
          assertCurrent: assertInstallation });
      }
    }
    for (const pack of systemPacks()) {
      const { manifest, localePacks: reader } = pack;
      const locale = matchLocale(caller.locale ?? activeLocale(), manifest.ui.locales?.available ?? [], reader?.default ?? DEFAULT_WEB_LOCALE);
      const title = systemSkillPackWords(pack, caller.locale).name;
      for (const declaration of manifest.methods ?? []) {
        const body = pack.bodies.find(item => item.entry_id === declaration.skill_id);
        const ready: SkillAvailability = body ? { available: true } : { available: false, reason: "resource_invalid" };
        result.push({ declaration, display: skillDisplayWords(declaration, reader, locale), body: body?.body ?? "",
          availability: ready.available && declaration.connector_categories?.length ? categoryAvailability(declaration.connector_categories, accounts) ?? ready : ready,
          default_state: pack.skill_default_states?.[declaration.skill_id] ?? pack.default_state, ...categoryFacts(declaration.connector_categories),
          ref: { source: { kind: "plugin", plugin_id: manifest.plugin_uuid }, skill_id: declaration.skill_id, install_id: systemPackInstallId(manifest.plugin_uuid) },
          pack: { plugin_id: manifest.plugin_uuid, title, publisher_label: "Molis Work", scope: "home" },
          assertCurrent: () => {} });
      }
    }
    for (const owner of HOST_METHOD_OWNERS) {
      const locale = caller.locale ?? activeLocale();
      for (const method of owner.methods) {
        const { body, ...declaration } = method;
        result.push({ declaration, display: owner.display(method, locale), body, availability: { available: true }, default_state: "manual",
          ref: { source: { kind: "plugin", plugin_id: owner.owner_id }, skill_id: method.skill_id, install_id: hostMethodInstallId(owner.owner_id) },
          pack: { plugin_id: owner.owner_id, title: owner.title(locale), publisher_label: "Molis Work", scope: "home" },
          assertCurrent: () => {} });
      }
    }
    return use(result, activeScenes);
  };
  return { definitions, withSkills, recordStage: (caller, stage, refs) => recordSkillStage(home, caller, stage, refs), resource: (skill, path) => {
    const system = systemPacks().find(pack => systemPackInstallId(pack.manifest.plugin_uuid) === skill.ref.install_id);
    if (!system) return packages.skillResource(skill.ref.source.plugin_id, skill.ref.skill_id, path);
    const bytes = system.file(path);
    if (!bytes) throw skillErrors.read_refused("Skill resource missing or unreadable", { key: "workbench.skill-catalog.error.resource-unavailable" }, { reason: "resource_invalid" });
    return bytes;
  } };
}
