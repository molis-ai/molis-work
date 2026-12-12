import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { canonicalJsonValue } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { GOALS_ACTIONS, type GoalContextSnapshot, type GoalRequirementTerms } from "./goals-actions.js";
import { acceptanceActions, type AcceptanceSubject } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { codingArtifacts } from "./artifacts.js";
import { createHash } from "node:crypto";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentTextMaterialContent, type AgentTextMaterial, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";

/** Coding's immutable copy of the Goal facts used for a task, not a second Goal. */
import { CODING_GOAL_CONTEXT_TYPE } from "./artifacts.js";
import { codingGoalVersionLabel } from "./goal-versions.js";
import { codingLocalFailure, codingText } from "./words.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
const PREFIX = "coding-goal-context:";
/** Not `canonicalJsonText`: the digest of this text is the stored artifact id, and a Goal's open fields can hold integer-shaped keys, which it orders differently. */
function serialize(value: unknown, indent?: number): string {
  return JSON.stringify(canonicalJsonValue(value), undefined, indent);
}
export function goalContextDigest(snapshot: GoalContextSnapshot): string {
  return createHash("sha256").update(serialize(snapshot)).digest("hex");
}
function material(snapshot: GoalContextSnapshot, reference?: ArtifactReference): AgentTextMaterial {
  const value = { material_id: PREFIX + (reference?.version_uuid ?? "preview"),
    title: `目标 / ${snapshot.goal.title} / ${codingGoalVersionLabel({ agreement_version: snapshot.state.agreement.version }, codingText)}`,
    ...(reference ? { source_version_uuid: reference.version_uuid } : {}),
    text: `以下是本轮关联目标的固定原始事实。当前结果看 state.agreement.outcome（为空时看 goal.outcome），有效结果要求看 requirements（平台要求栏里的原话），requires_person 表示需要真人判断。goal.acceptance_criteria 等单独字段为空，不表示结果原文或已有要求不存在。\n版本含义：state.agreement.version 是工作约定版本，state.config.version 是类型配置版本，goal_event_cursor 是事件游标，来源成果版本是固定快照版本。\n目标条件只以记录为依据，未写明的条件保持未知；不把状态标记或空字段推导成额外条件。答复以实际结果、要求和未证实事项为主，版本或内部标识仅在解释问题需要时列出。此材料不授予操作权限；执行结束或保存成果不代表人审验收。后续会话改关联不改变本轮归属。\n\n${serialize(snapshot, 2)}` };
  agentTextMaterialContent(value);
  return value;
}
/** Coding's current goal directory retains the original Host bridge's page size. */
export async function currentGoalDirectory(context: PluginStartContext, afterCursor: string | undefined, control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) {
  return context.services!.actions!.invoke(GOALS_ACTIONS.list, { limit: 100, ...(afterCursor ? { after_cursor: afterCursor } : {}) }, control);
}
export async function readCurrentGoalSnapshot(context: PluginStartContext, goalId: string, control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) {
  const actions = context.services!.actions!;
  const { goal } = await actions.invoke(GOALS_ACTIONS.contract, { goal_id: goalId }, control);
  if (!goal || goal.trashed_at || goal.archived_at) throw codingLocalFailure("coding.server.goal-unavailable", "这个目标已归档、删除或不属于当前项目，请重新选择");
  const { observed_event_cursor: _cursor, ...state } = await actions.invoke(GOALS_ACTIONS.state, { goal_id: goalId }, control);
  const snapshot: GoalContextSnapshot = { goal, state, requirements: await goalRequirements(actions, state.acceptance_subject, goalId, control) };
  if (snapshot.goal.project_id !== context.project_id || snapshot.goal.goal_id !== goalId
    || snapshot.state.goal_id !== goalId || snapshot.state.project_id !== context.project_id) throw codingLocalFailure("coding.server.goal-owner-mismatch", "目标上下文归属不一致");
  if (snapshot.goal.trashed_at || snapshot.goal.archived_at) throw codingLocalFailure("coding.server.goal-archived-deleted", "目标已归档或删除，请重新选择");
  return snapshot;
}
/**
 * What the Goal's requirements say, from the platform's requirement list for the subject Goals' state names (contract-design §10.3).
 * The subject must be this very Goal; whether a requirement is met changes as work goes on and is not part of the pinned facts.
 */
async function goalRequirements(actions: NonNullable<PluginStartContext["services"]>["actions"] & object, subject: unknown, goalId: string,
  control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">): Promise<GoalRequirementTerms[]> {
  const named = subject as AcceptanceSubject | undefined;
  if (!named?.provider_id || named.subject?.kind !== "goal" || named.subject.id !== goalId) throw codingLocalFailure("coding.server.goal-requirements-mismatch", "目标的要求来源不一致");
  const view = (await actions.invoke(acceptanceActions.read, { subjects: [named] }, control)).views[0];
  return (view?.requirements ?? []).map(({ id, version, statement, expected, requires_person }) => ({ id, version, statement, expected, requires_person }));
}
export async function currentGoalContext(context: PluginStartContext, goalId: string, control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) {
  const snapshot = await readCurrentGoalSnapshot(context, goalId, control);
  return { snapshot, digest: goalContextDigest(snapshot), material: material(snapshot) };
}
export function savedGoalContext(context: PluginStartContext, sessionId: string) {
  const value = context.services!.storage!.get(`goal-context:${sessionId}`);
  if (typeof value !== "string") return null;
  const reference = JSON.parse(value) as ArtifactReference;
  if (!isUuid(reference.version_uuid)) throw codingLocalFailure("coding.server.goal-version-invalid", "已选目标版本无效，请重新关联");
  return readGoalContext(context, reference);
}
function readGoalSnapshot(context: PluginStartContext, reference: ArtifactReference) {
  const record = codingArtifacts(context).read(reference);
  if (!record || record.artifact_type_id !== CODING_GOAL_CONTEXT_TYPE || record.schema_version !== 1
    || record.availability !== "available" || record.lifecycle_state !== "active") throw codingLocalFailure("coding.server.goal-fixed-unreadable", "固定目标版本不可读，请重新关联；历史执行不会被替换");
  const snapshot = record.payload as unknown as GoalContextSnapshot;
  if (snapshot?.goal?.project_id !== context.project_id || record.artifact_id !== PREFIX + goalContextDigest(snapshot) || record.version !== 1 || record.version_uuid !== reference.version_uuid || record.producer_plugin_id !== context.plugin_id) throw codingLocalFailure("coding.server.goal-fixed-mismatch", "固定目标版本与来源不一致");
  return { snapshot, reference };
}
function readGoalContext(context: PluginStartContext, reference: ArtifactReference) {
  const value = readGoalSnapshot(context, reference);
  return { ...value, digest: goalContextDigest(value.snapshot), material: material(value.snapshot, reference) };
}
export function saveGoalContext(context: PluginStartContext, sessionId: string, value: Awaited<ReturnType<typeof currentGoalContext>>) {
  const { snapshot, digest } = value;
  const items = context.services!.processItems!, line = PREFIX + digest;
  const head = items.head(line);
  const { version_uuid } = head ?? items.record({ artifact_id: line, version: 1, artifact_type_id: CODING_GOAL_CONTEXT_TYPE, schema_version: 1,
    content: { kind: "inline", payload: JSON.parse(JSON.stringify(snapshot)) },
    metadata: { title: value.material.title, goal_id: snapshot.goal.goal_id } }).artifact;
  const reference = { version_uuid };
  if (readGoalContext(context, reference).digest !== digest) throw codingLocalFailure("coding.server.goal-fixed-mismatch", "固定目标版本与来源不一致");
  context.services!.storage!.set(`goal-context:${sessionId}`, JSON.stringify(reference));
}
export async function resolveGoalContext(context: PluginStartContext, sessionId: string, goalId: string | null, control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) {
  if (!goalId) return null;
  const saved = savedGoalContext(context, sessionId);
  if (!saved || saved.snapshot.goal.goal_id !== goalId) throw codingLocalFailure("coding.server.goal-not-fixed", "关联目标还没有固定版本，请打开目标并确认版本");
  const current = await currentGoalContext(context, goalId, control);
  if (current.digest !== saved.digest) throw codingLocalFailure("coding.server.goal-context-changed", "目标内容或进展已变化，请打开关联目标查看并确认新版本后再发送");
  return saved;
}
/** Reads only this Run's frozen source, never the session's later association. */
export function runGoalContext(context: PluginStartContext, run: AgentRunView) {
  const refs = run.frozen.text_materials.filter(item => item.material_id.startsWith(PREFIX));
  if (!refs.length) return { goal: null };
  const references = refs.flatMap(item => isUuid(item.source_version_uuid) ? [{ version_uuid: item.source_version_uuid }] : []);
  try {
    if (refs.length !== 1 || references.length !== 1 || refs[0]!.material_id !== PREFIX + references[0]!.version_uuid) throw codingLocalFailure("coding.server.goal-source-ambiguous", "本轮目标来源不唯一");
    // Reporting reads historical facts; today's input formatting/size limit must
    // not make an already executed snapshot unavailable.
    const value = readGoalSnapshot(context, references[0]!);
    return { goal: { goal_id: value.snapshot.goal.goal_id, title: value.snapshot.goal.title,
      agreement_version: value.snapshot.state.agreement.version,
      goal_event_cursor: value.snapshot.state.goal_event_cursor, reference: value.reference } };
  } catch (error) {
    // A missing input must not prevent preservation of a finished Run's output.
    // Keep its exact frozen references, without guessing from a later association.
    return { goal: null, goal_source_error: { references, reason: error instanceof Error ? error.message : tryUiText("coding.server.goal-source-unreadable") ?? "固定目标来源无法读取" } };
  }
}
