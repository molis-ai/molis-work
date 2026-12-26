import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { canonicalJsonValue } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { GOALS_ACTIONS, type GoalContextSnapshot, type GoalRequirementTerms } from "./goals-actions.js";
import { acceptanceActions, type AcceptanceSubject } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { codingArtifacts } from "./artifacts.js";
import { createHash } from "node:crypto";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { planTextMaterial, type AgentTextMaterial, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";

/** Coding's immutable copy of the Goal facts used for a task, not a second Goal. */
import { CODING_GOAL_CONTEXT_TYPE } from "./artifacts.js";
import { codingData } from "./model-data.js";
import { codingErrors, codingRefusalText } from "./words.js";
import { codingActionControl, type CodingBeforeWrite } from "./route-entry.js";
const PREFIX = "coding-goal-context:";
/** The Goal's one name in the conversation: the newest reading holds in place of the one before. Which reading it was is its `source_version_uuid`. */
const GOAL_MATERIAL = "coding-goal";
/** Not `canonicalJsonText`: the digest of this text is the stored artifact id, and a Goal's open fields can hold integer-shaped keys, which it orders differently. */
function serialize(value: unknown, indent?: number): string {
  return JSON.stringify(canonicalJsonValue(value), undefined, indent);
}
const digestOf = (value: unknown) => createHash("sha256").update(serialize(value)).digest("hex");
/** What was read is kept under all of it, how far the Goal had come included: the same reading is one artifact. */
const lineOf = (snapshot: GoalContextSnapshot) => PREFIX + digestOf(snapshot);
const ASKED = ["title", "outcome", "why", "business_logic", "in_scope", "out_of_scope", "constraints", "required_inputs", "promised_outputs"] as const;
/**
 * What the Goal asks: its words and bounds, the agreement, the requirements and the decisions in force. How far it has come (its status,
 * reports, events and times) is no part of it, so work on a Goal is never taken for a change of it.
 */
export function goalContextDigest({ goal, state, requirements }: GoalContextSnapshot): string {
  return digestOf({ project_id: goal.project_id, goal_id: goal.goal_id, asked: ASKED.map(field => goal[field] ?? null),
    agreement: state.agreement, decisions: state.current_decisions ?? null, requirements });
}
function material(snapshot: GoalContextSnapshot, reference?: ArtifactReference): AgentTextMaterial {
  const value = { material_id: GOAL_MATERIAL, must_hold: true as const,
    title: snapshot.goal.title,
    ...(reference ? { source_version_uuid: reference.version_uuid } : {}),
    ...codingData("goal_snapshot", snapshot), quotes: [{ subject: { kind: "goal", id: snapshot.goal.goal_id }, pin: { mode: "current" as const, read_revision: String(snapshot.state.goal_event_cursor) } }] };
  return planTextMaterial(value);
}
/** Coding's current goal directory retains the original Host bridge's page size. */
export async function currentGoalDirectory(context: PluginStartContext, afterCursor: string | undefined, control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) {
  return context.services!.actions!.invoke(GOALS_ACTIONS.list, { limit: 100, ...(afterCursor ? { after_cursor: afterCursor } : {}) }, control);
}
export async function readCurrentGoalSnapshot(context: PluginStartContext, goalId: string, control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) {
  const actions = context.services!.actions!;
  const { goal } = await actions.invoke(GOALS_ACTIONS.contract, { goal_id: goalId }, control);
  if (!goal || goal.trashed_at || goal.archived_at) throw codingErrors.invalid("Goal is unavailable in this project", { key: "coding.server.goal-unavailable" });
  const { observed_event_cursor: _cursor, ...state } = await actions.invoke(GOALS_ACTIONS.state, { goal_id: goalId }, control);
  const snapshot: GoalContextSnapshot = { goal, state, requirements: await goalRequirements(actions, state.acceptance_subject, goalId, control) };
  if (snapshot.goal.project_id !== context.project_id || snapshot.goal.goal_id !== goalId
    || snapshot.state.goal_id !== goalId || snapshot.state.project_id !== context.project_id) throw codingErrors.invalid("Goal context belongs to another project or goal", { key: "common.error.invalid" });
  if (snapshot.goal.trashed_at || snapshot.goal.archived_at) throw codingErrors.invalid("Goal is archived or deleted", { key: "coding.server.goal-archived-deleted" });
  return snapshot;
}
/**
 * What the Goal's requirements say, from the platform's requirement list for the subject Goals' state names (contract-design §10.3).
 * The subject must be this very Goal; whether a requirement is met changes as work goes on and is not part of the pinned facts.
 */
async function goalRequirements(actions: NonNullable<PluginStartContext["services"]>["actions"] & object, subject: unknown, goalId: string,
  control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">): Promise<GoalRequirementTerms[]> {
  const named = subject as AcceptanceSubject | undefined;
  if (!named?.provider_id || named.subject?.kind !== "goal" || named.subject.id !== goalId) throw codingErrors.invalid("Goal requirements have a mismatched source", { key: "common.error.invalid" });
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
  if (!isUuid(reference.version_uuid)) throw codingErrors.invalid("Invalid linked goal version", { key: "coding.server.goal-version-invalid" });
  return readGoalContext(context, reference);
}
function readGoalSnapshot(context: PluginStartContext, reference: ArtifactReference) {
  const record = codingArtifacts(context).read(reference);
  if (!record || record.artifact_type_id !== CODING_GOAL_CONTEXT_TYPE || record.schema_version !== 1
    || record.availability !== "available" || record.lifecycle_state !== "active") throw codingErrors.invalid("Cannot read the fixed goal", { key: "coding.server.goal-fixed-unreadable" });
  const snapshot = record.payload as unknown as GoalContextSnapshot;
  if (snapshot?.goal?.project_id !== context.project_id || record.artifact_id !== lineOf(snapshot) || record.version !== 1 || record.version_uuid !== reference.version_uuid || record.producer_plugin_id !== context.plugin_id) throw codingErrors.invalid("Fixed goal does not match its source", { key: "common.error.invalid" });
  return { snapshot, reference };
}
function readGoalContext(context: PluginStartContext, reference: ArtifactReference) {
  const value = readGoalSnapshot(context, reference);
  return { ...value, digest: goalContextDigest(value.snapshot), material: material(value.snapshot, reference) };
}
/** Keeps the Goal as it was read. `link` makes it the one the conversation goes by. */
export function keepGoalContext(context: PluginStartContext, sessionId: string, { snapshot, material }: Awaited<ReturnType<typeof currentGoalContext>>) {
  const items = context.services!.processItems!, line = lineOf(snapshot);
  const { version_uuid } = items.head(line) ?? items.record({ artifact_id: line, version: 1, artifact_type_id: CODING_GOAL_CONTEXT_TYPE, schema_version: 1,
    content: { kind: "inline", payload: JSON.parse(JSON.stringify(snapshot)) },
    metadata: { title: material.title, goal_id: snapshot.goal.goal_id } }).artifact;
  return { ...readGoalContext(context, { version_uuid }), link: () => { context.services!.storage!.set(`goal-context:${sessionId}`, JSON.stringify({ version_uuid })); } };
}
/**
 * The linked Goal as a round starts: always as it is now, kept behind the round's own write check. `changed`: what it asks is not what the
 * conversation last went by, so the page can say so; how far it has come is no change. The round links it once it has started. A deleted or
 * archived one, or one no longer readable, still refuses.
 */
export async function resolveGoalContext(context: PluginStartContext, sessionId: string, goalId: string | null, beforeWrite: CodingBeforeWrite) {
  if (!goalId) return null;
  const saved = savedGoalContext(context, sessionId);
  if (!saved || saved.snapshot.goal.goal_id !== goalId) throw codingErrors.invalid("Linked goal has no fixed version", { key: "coding.server.goal-not-fixed" });
  const current = await currentGoalContext(context, goalId, codingActionControl(beforeWrite));
  await beforeWrite(); beforeWrite.assert_current();
  return { ...keepGoalContext(context, sessionId, current), changed: current.digest !== saved.digest };
}
/** Reads only this Run's frozen source, never the session's later association. */
export function runGoalContext(context: PluginStartContext, run: AgentRunView) {
  const refs = run.frozen.text_materials.filter(item => item.material_id === GOAL_MATERIAL);
  if (!refs.length) return { goal: null };
  const references = refs.flatMap(item => isUuid(item.source_version_uuid) ? [{ version_uuid: item.source_version_uuid }] : []);
  try {
    if (refs.length !== 1 || references.length !== 1) throw codingErrors.invalid("Round has ambiguous goal sources", { key: "common.error.invalid" });
    // Reporting reads historical facts; today's input formatting/size limit must
    // not make an already executed snapshot unavailable.
    const value = readGoalSnapshot(context, references[0]!);
    return { goal: { goal_id: value.snapshot.goal.goal_id, title: value.snapshot.goal.title,
      agreement_version: value.snapshot.state.agreement.version,
      goal_event_cursor: value.snapshot.state.goal_event_cursor, reference: value.reference } };
  } catch (error) {
    // A missing input must not prevent preservation of a finished Run's output.
    // Keep its exact frozen references, without guessing from a later association.
    return { goal: null, goal_source_error: { references, reason: codingRefusalText(error, "coding.server.goal-source-unreadable") } };
  }
}
