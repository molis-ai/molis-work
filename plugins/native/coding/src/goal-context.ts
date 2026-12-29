import { isUsableVersion } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { canonicalJsonValue, processItemVersionUuid } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { GOALS_ACTIONS, type GoalContextSnapshot, type GoalRequirementTerms } from "./goals-actions.js";
import { acceptanceActions, type AcceptanceSubject, type AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { codingArtifacts } from "./artifacts.js";
import { createHash } from "node:crypto";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { planTextMaterial, type AgentRunRef, type AgentTextMaterial, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";

/** Coding's immutable copy of the Goal facts used for a task, not a second Goal. */
import { CODING_GOAL_CONTEXT_TYPE } from "./artifacts.js";
import { codingData } from "./model-data.js";
import { codingErrors, codingRefusalText } from "./words.js";
import { rethrowIfCancelledOrDenied } from "./errors.js";
import { codingActionControl, type CodingBeforeWrite } from "./route-entry.js";
import type { CodingActivation } from "./route-activation.js";
import type { CodingRound } from "./rounds.js";
import { codingRoundMaterials } from "./contract.js";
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
const stored = (snapshot: GoalContextSnapshot) => JSON.parse(JSON.stringify(snapshot));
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
export const readCurrentGoalSnapshot = async (...asked: Parameters<typeof readGoalNow>): Promise<GoalContextSnapshot> => (await readGoalNow(...asked)).snapshot;
/** The Goal as it is now, and whether the last change of what it asks was the person's own: of its outcome, its requirements or the decisions in force, which are always theirs. */
async function readGoalNow(context: PluginStartContext, goalId: string, control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) {
  const actions = context.services!.actions!;
  const { goal } = await actions.invoke(GOALS_ACTIONS.contract, { goal_id: goalId }, control);
  if (!goal || goal.trashed_at || goal.archived_at) throw codingErrors.invalid("Goal is unavailable in this project", { key: "coding.server.goal-unavailable" });
  const { observed_event_cursor: _cursor, ...state } = await actions.invoke(GOALS_ACTIONS.state, { goal_id: goalId }, control);
  const { requirements, asked } = await goalRequirements(actions, state.acceptance_subject, goalId, control), snapshot: GoalContextSnapshot = { goal, state, requirements };
  if (snapshot.goal.project_id !== context.project_id || snapshot.goal.goal_id !== goalId
    || snapshot.state.goal_id !== goalId || snapshot.state.project_id !== context.project_id) throw codingErrors.invalid("Goal context belongs to another project or goal", { key: "common.error.invalid" });
  if (snapshot.goal.trashed_at || snapshot.goal.archived_at) throw codingErrors.invalid("Goal is archived or deleted", { key: "coding.server.goal-archived-deleted" });
  const { updated_at, updated_by_person } = state.agreement;
  const changes = [...(updated_at ? [{ at: updated_at, by_person: updated_by_person }] : []), ...(asked ? [asked] : []), ...(state.current_decisions ?? []).map(({ recorded_at }) => ({ at: recorded_at, by_person: true }))];
  const last = changes.reduce((latest, { at }) => at > latest ? at : latest, "");
  return { snapshot, by_person: changes.length > 0 && changes.every(({ at, by_person }) => by_person || at !== last) };
}
/**
 * What the Goal's requirements say, from the platform's requirement list for the subject Goals' state names (contract-design §10.3).
 * The subject must be this very Goal; whether a requirement is met changes as work goes on and is not part of the pinned facts.
 */
async function goalRequirements(actions: NonNullable<PluginStartContext["services"]>["actions"] & object, subject: unknown, goalId: string,
  control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">): Promise<{ requirements: GoalRequirementTerms[]; asked: AcceptanceView["asked"] }> {
  const named = subject as AcceptanceSubject | undefined;
  if (!named?.provider_id || named.subject?.kind !== "goal" || named.subject.id !== goalId) throw codingErrors.invalid("Goal requirements have a mismatched source", { key: "common.error.invalid" });
  const view = (await actions.invoke(acceptanceActions.read, { subjects: [named] }, control)).views[0];
  return { requirements: (view?.requirements ?? []).map(({ id, version, statement, expected, requires_person }) => ({ id, version, statement, expected, requires_person })), asked: view?.asked ?? null };
}
export async function currentGoalContext(context: PluginStartContext, goalId: string, control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) {
  const { snapshot, by_person } = await readGoalNow(context, goalId, control);
  return { snapshot, by_person, digest: goalContextDigest(snapshot), material: material(snapshot) };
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
    || !isUsableVersion(record)) throw codingErrors.invalid("Cannot read the fixed goal", { key: "coding.server.goal-fixed-unreadable" });
  const snapshot = record.payload as unknown as GoalContextSnapshot;
  if (snapshot?.goal?.project_id !== context.project_id || record.artifact_id !== lineOf(snapshot) || record.version !== 1 || record.version_uuid !== reference.version_uuid || record.producer_plugin_id !== context.plugin_id) throw codingErrors.invalid("Fixed goal does not match its source", { key: "common.error.invalid" });
  return { snapshot, reference };
}
function readGoalContext(context: PluginStartContext, reference: ArtifactReference) {
  const value = readGoalSnapshot(context, reference);
  return { ...value, digest: goalContextDigest(value.snapshot), material: material(value.snapshot, reference) };
}
/** Keeps the Goal as it was read. `link` makes it the one the conversation goes by. */
export function keepGoalContext(context: PluginStartContext, sessionId: string, snapshot: GoalContextSnapshot) {
  const items = context.services!.processItems!, line = lineOf(snapshot);
  const { version_uuid } = items.head(line) ?? items.record({ artifact_id: line, version: 1, artifact_type_id: CODING_GOAL_CONTEXT_TYPE, schema_version: 1,
    content: { kind: "inline", payload: stored(snapshot) },
    metadata: { title: snapshot.goal.title, goal_id: snapshot.goal.goal_id } }).artifact;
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
  return { ...keepGoalContext(context, sessionId, current.snapshot), changed: current.digest !== saved.digest };
}
const roundKey = ({ session_id, run_id }: AgentRunRef) => `${session_id}:${run_id}`;
/** What rounds the platform started were given of their Goals, until Coding has taken them in: the call that gives it only reads. */
export const goalsGiven = () => ({ /** By the version each will be kept as. */ renewed: new Map<string, GoalContextSnapshot>(), /** The rounds gone on from while a change was left out. */ passedOver: new Set<string>() });
/** What is kept of a Goal, or null where it can no longer be read. */
function kept(read: () => ReturnType<typeof readGoalContext> | null) {
  try { return read(); } catch (error) { rethrowIfCancelledOrDenied(error); return null; }
}
/**
 * A conversation that goes on by itself goes by the Goal as the person last left it (decided 2026-12-26), all of it as it stands then. Kept as
 * the round is taken in (`goalTakenIn`), so its report can cite it. Where somebody else changed it last, the round goes by what the one that waited had, and its record says so.
 */
export const codingRoundGoal = ({ context, execution, projectId, goals }: CodingActivation): ActionHandlerBinding => bindActionHandler(codingRoundMaterials, async ({ session: { session_id }, goes_on }, call) => {
  const version_uuid = goes_on?.held.find(({ id }) => id === GOAL_MATERIAL)?.version_uuid, record = version_uuid && call.runtime_session_id === session_id && goes_on!.from.session_id === session_id && execution.sessions.byRuntimeSession(projectId, session_id);
  if (!record) return { materials: [] };
  const from = roundKey(goes_on!.from), renewed = goals.renewed.get(version_uuid!);
  goals.passedOver.delete(from);
  // One the app closed on before it was kept is gone: what the conversation went by before it says which Goal, and what has changed.
  const had = renewed ? { snapshot: renewed, digest: goalContextDigest(renewed) } : kept(() => readGoalContext(context, { version_uuid: version_uuid! })) ?? savedGoalContext(context, record.session_id);
  if (!had) return { materials: [] };
  const now = await currentGoalContext(context, had.snapshot.goal.goal_id, call);
  if (now.digest === had.digest) return { materials: [] };
  if (!now.by_person) { goals.passedOver.add(from); return { materials: [] }; }
  const { snapshot, material: { title, text, material_notice_offsets, quotes } } = now, as = processItemVersionUuid({ artifact_id: lineOf(snapshot), version: 1, payload: stored(snapshot) });
  goals.renewed.set(as, snapshot);
  return { materials: [{ id: GOAL_MATERIAL, title, text, ...(material_notice_offsets ? { material_notice_offsets } : {}), ...(quotes ? { quotes } : {}), renews: { version_uuid: as } }] };
});
/**
 * What the record of a round the platform started says of the Goal: that it had changed, and then the conversation goes by it from here on as after
 * any round, or that a change was left out. The version it goes by is kept here. A Goal read before the one the conversation goes by now, or
 * another one, links nothing; one the app closed on before it was kept is only gone from the record, as `runGoalContext` says of it.
 */
export function goalTakenIn({ context, goals }: CodingActivation, sessionId: string, { frozen: { text_materials, continued_from } }: AgentRunView): Pick<CodingRound, "goal_changed" | "goal_passed_over"> {
  const version_uuid = text_materials.find(item => item.material_id === GOAL_MATERIAL)?.source_version_uuid;
  if (!version_uuid) return {};
  if (continued_from && goals.passedOver.delete(roundKey(continued_from))) return { goal_passed_over: true };
  const renewed = goals.renewed.get(version_uuid), saved = kept(() => savedGoalContext(context, sessionId));
  const taken = renewed ? keepGoalContext(context, sessionId, renewed) : kept(() => readGoalContext(context, { version_uuid }));
  goals.renewed.delete(version_uuid);
  if (!taken || !saved || saved.snapshot.goal.goal_id !== taken.snapshot.goal.goal_id || saved.digest === taken.digest || saved.snapshot.state.goal_event_cursor > taken.snapshot.state.goal_event_cursor) return {};
  context.services!.storage!.set(`goal-context:${sessionId}`, JSON.stringify({ version_uuid }));
  return { goal_changed: true };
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
