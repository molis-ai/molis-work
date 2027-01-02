import { parseCodingPlan, planToRevise, planToRun, proposedPlan, type CodingPlanContent } from "./plan-content.js";
import { joinMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { codingData } from "./model-data.js";
import { codingErrors } from "./words.js";
import { codingArtifacts, CODING_PLAN_SCHEMA_VERSION, CODING_PLAN_TYPE } from "./artifacts.js";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { readRound, roundRequest, roundTask, type CodingRunView } from "./rounds.js";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { planTextMaterial, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";

interface PlanningInput {
  readonly task: string;
  readonly notes?: readonly string[];
  /** The local round holds its evidence, never a portable plan or an editable task. */
  readonly evidence_run_id?: string;
}

export function validPlanningInput(source: PlanningInput): boolean {
  return typeof source.task === "string"
    && (source.notes === undefined || Array.isArray(source.notes) && source.notes.every(note => typeof note === "string"))
    && (source.evidence_run_id === undefined || typeof source.evidence_run_id === "string" && !!source.evidence_run_id);
}

export function planningFields(source: PlanningInput): PlanningInput {
  return { task: source.task, ...(source.notes ? { notes: source.notes } : {}),
    ...(source.evidence_run_id ? { evidence_run_id: source.evidence_run_id } : {}) };
}

export interface CodingPlanDraft {
  revision: number;
  content: CodingPlanContent;
  /** The planning round that wrote it. Its record on this device is what says the plan may be changed, run and compared with the code here. */
  source: PlanningInput & { session_id: string; run_id: string };
  /** The version fixed of this very revision, once a round was started or queued with it. */
  confirmed: ArtifactReference | null;
}
/** What is fixed for a round: the plan as it then was, without what belongs to this device. */
export type CodingFixedPlan = CodingPlanDraft & { confirmed: ArtifactReference };
export function portableCodingPlan(draft: CodingPlanDraft): Omit<CodingPlanDraft, "confirmed"> {
  return { revision: draft.revision, content: draft.content,
    source: { session_id: draft.source.session_id, run_id: draft.source.run_id, ...planningFields(draft.source) } };
}
/**
 * The task a plan serves. A plan worked out over several planning rounds belongs to the request that started them;
 * what was said in later planning rounds is kept as notes, named as such: nothing checked that the plan took each one up
 * (specs/ai-input-receipts G14). A resumed round adds nothing of its own. `chain` runs oldest first and ends with the
 * round the proposal came from.
 */
export function planTask(chain: readonly CodingRunView[]): PlanningInput {
  const [root, ...later] = chain;
  const task = root && roundTask(root);
  if (!task) throw codingErrors.invalid("Original round request is missing", { key: "coding.turn.request-unavailable" });
  const notes = later.filter(run => !run.round?.continues && !run.round?.resumes).map(roundRequest).filter(Boolean);
  return { task, ...(notes.length ? { notes } : {}), ...(root.round?.model_origin ? { evidence_run_id: root.ref.run_id } : {}) };
}

/** Only execution assembles the input. A fixed plan never brings authority to read a different session. */
export function planExecutionTask(context: PluginStartContext, runtimeSession: string | null, source: PlanningInput): MaterialText {
  const stored = source.evidence_run_id && runtimeSession
    ? readRound(context.services?.storage, { session_id: runtimeSession, run_id: source.evidence_run_id }) : undefined;
  if (source.evidence_run_id && (!stored?.model_origin || stored.origin_task !== source.task)) throw codingErrors.invalid("Plan source does not match the session", { key: "coding.server.plan-source-mismatch" });
  const original = stored?.model_origin ?? { text: source.task };
  return source.notes?.length ? joinMaterialText(original, "\n\n", codingData("planning_notes", source.notes)) : original;
}
/** The plan a finished planning round handed in, with the task it serves. Revising `current`, its steps keep their names and what the person settled. */
export function planFromRun(sessionId: string, run: CodingRunView, earlier: readonly CodingRunView[] = [], current?: CodingPlanContent): Pick<CodingPlanDraft, "content" | "source"> {
  if (run.phase !== "completed" || run.frozen.role_id !== "planner") throw codingErrors.invalid("Planning round is not complete", { key: "coding.server.plan-wait-turn" });
  const content = proposedPlan(run, current);
  if (!content) throw codingErrors.invalid("Planning round has no usable plan", { key: "coding.server.plan-answer-invalid" });
  return { content, source: { session_id: sessionId, run_id: run.ref.run_id, ...planTask([...earlier, run]) } };
}
export function planLine(sessionId: string, revision: number): string {
  return `coding-plan:${sessionId}:${revision}`;
}
export function confirmedPlan(context: PluginStartContext, sessionId: string, revision: number | undefined, pinned: ArtifactReference): CodingFixedPlan {
  const record = codingArtifacts(context).read(pinned);
  if (!record || record.artifact_type_id !== CODING_PLAN_TYPE || record.schema_version !== CODING_PLAN_SCHEMA_VERSION
    || record.version_uuid !== pinned.version_uuid || record.version !== 1 || record.producer_plugin_id !== context.plugin_id
    || record.project_id !== context.project_id || record.content_kind !== "inline" || record.availability !== "available"
    || record.lifecycle_state !== "active") throw codingErrors.invalid("Cannot read the confirmed plan", { key: "coding.server.plan-confirmed-unreadable" });
  const plan = record.payload as Omit<CodingPlanDraft, "confirmed"> | null;
  if (!plan || !Number.isSafeInteger(plan.revision) || plan.revision < 1 || (revision !== undefined && revision !== plan.revision)
    || record.artifact_id !== planLine(sessionId, plan.revision) || plan.source?.session_id !== sessionId || typeof plan.source?.run_id !== "string" || !plan.source.run_id
    || !validPlanningInput(plan.source) || Object.keys(plan.source).some(key => !["run_id", "session_id", "task", "notes", "evidence_run_id"].includes(key))
    || Object.keys(plan).sort().join() !== "content,revision,source") throw codingErrors.invalid("Plan source does not match the session", { key: "coding.server.plan-source-mismatch" });
  return { ...plan, content: parseCodingPlan(plan.content), confirmed: { version_uuid: record.version_uuid } };
}
/** A plan already fixed that a send names: by the round whose unfinished plan goes on, or by the queue that held it. None for a send that runs no plan, or the one on the page. */
export function pinnedPlan(context: PluginStartContext, sessionId: string, body: Record<string, unknown>): CodingFixedPlan | null {
  const revision = body.plan_revision, uuid = body.plan_version_uuid, continuing = body.continue_plan_of !== undefined;
  if (uuid === undefined && !continuing) return null;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || !isUuid(uuid) || body.intent !== "execute") throw codingErrors.invalid("Missing or incompatible confirmed plan", { key: "coding.server.continue-plan" });
  return confirmedPlan(context, sessionId, revision, { version_uuid: uuid });
}

/** What the round that runs a plan goes by. */
export function planMaterial(plan: CodingFixedPlan): AgentTextMaterial {
  const ref = plan.confirmed;
  return planTextMaterial({ material_id: ref.version_uuid, source_version_uuid: ref.version_uuid,
    subject: { kind: "coding_plan", id: plan.source.session_id }, read_revision: String(plan.revision), title: plan.content.title,
    ...codingData("confirmed_plan", { revision: plan.revision, ...planToRun(plan.content), grants_permissions: false, steps_verified: false }) });
}

/** The material a planning round carries when it was given the plan on the page to revise. */
export const PLAN_DRAFT_MATERIAL = "plan-draft";
/** What a planning round is given of the plan on the page, with what the person changed and wrote on it. */
export function planDraftMaterial(plan: CodingPlanDraft): AgentTextMaterial {
  return planTextMaterial({ material_id: PLAN_DRAFT_MATERIAL, title: plan.content.title, this_round_only: true, ...codingData("current_plan", planToRevise(plan.content)) });
}
