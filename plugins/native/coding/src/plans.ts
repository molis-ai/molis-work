import { joinMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { codingData } from "./model-data.js";
import { codingArtifacts } from "./artifacts.js";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { readRound, roundRequest, roundTask, type CodingRunView } from "./rounds.js";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { planTextMaterial, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLAN_SCHEMA_VERSION, CODING_PLAN_TYPE } from "./artifacts.js";
import { parseCodingPlan, parseSubmittedPlan, type CodingPlanContent } from "./plan-content.js";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { codingErrors } from "./words.js";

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
  source: PlanningInput & { session_id: string; run_id: string; workspace_path: string };
  confirmed: ArtifactReference | null;
}
/** A confirmed fact can travel; the planning Runtime's directory and authority cannot. */
export type CodingFixedPlan = Omit<CodingPlanDraft, "source"> & {
  source: Omit<CodingPlanDraft["source"], "workspace_path">;
};
export function portableCodingPlan(draft: CodingPlanDraft): Omit<CodingFixedPlan, "confirmed"> {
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
export function planFromRun(sessionId: string, run: CodingRunView, earlier: readonly CodingRunView[] = []): Omit<CodingPlanDraft, "revision" | "confirmed"> {
  if (run.phase !== "completed" || run.frozen.role_id !== "planner") throw codingErrors.invalid("Planning round is not complete", { key: "coding.server.plan-wait-turn" });
  if (!run.frozen.directory) throw codingErrors.invalid("Planning round has no authorized directory", { key: "coding.server.plan-need-workspace" });
  const content = parseSubmittedPlan(run);
  if (!content) throw codingErrors.invalid("Planning round has no usable plan", { key: "coding.server.plan-answer-invalid" });
  return { content, source: { session_id: sessionId, run_id: run.ref.run_id, ...planTask([...earlier, run]), workspace_path: run.frozen.directory.canonical_path } };
}
export function planLine(sessionId: string, revision: number): string {
  return `coding-plan:${sessionId}:${revision}`;
}
export function confirmedPlan(context: PluginStartContext, sessionId: string, revision: number | undefined, pinned: ArtifactReference) {
  const record = codingArtifacts(context).read(pinned);
  if (!record || record.artifact_type_id !== CODING_PLAN_TYPE || record.schema_version !== CODING_PLAN_SCHEMA_VERSION
    || record.version_uuid !== pinned.version_uuid || record.version !== 1 || record.producer_plugin_id !== context.plugin_id
    || record.project_id !== context.project_id || record.content_kind !== "inline" || record.availability !== "available"
    || record.lifecycle_state !== "active") throw codingErrors.invalid("Cannot read the confirmed plan", { key: "coding.server.plan-confirmed-unreadable" });
  const plan = record.payload as Omit<CodingFixedPlan, "confirmed"> | null;
  if (!plan || !Number.isSafeInteger(plan.revision) || plan.revision < 1 || (revision !== undefined && revision !== plan.revision)
    || record.artifact_id !== planLine(sessionId, plan.revision) || plan.source?.session_id !== sessionId || typeof plan.source?.run_id !== "string" || !plan.source.run_id
    || !validPlanningInput(plan.source) || Object.keys(plan.source).some(key => !["run_id", "session_id", "task", "notes", "evidence_run_id"].includes(key))
    || Object.keys(plan).sort().join() !== "content,revision,source") throw codingErrors.invalid("Plan source does not match the session", { key: "coding.server.plan-source-mismatch" });
  const content = parseCodingPlan(plan.content);
  if (content.blockers) throw codingErrors.invalid("Plan has unresolved blockers", { key: "coding.server.plan-blocked" });
  return { ...plan, content, confirmed: { version_uuid: record.version_uuid } };
}
/** The client pins the confirmed plan when starting or queuing work. A draft revision only guards against stale edits. */
export function planForExecution(context: PluginStartContext, sessionId: string, body: Record<string, unknown>, draft: CodingPlanDraft | null, continuing: boolean) {
  const revision = body.plan_revision, uuid = body.plan_version_uuid;
  if (!continuing && revision === undefined && uuid === undefined) return null;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || !isUuid(uuid) || !["execute", "parallel"].includes(String(body.intent))) {
    throw codingErrors.invalid("Missing or incompatible confirmed plan", { key: continuing ? "coding.server.continue-plan" : "coding.server.plan-confirm-first" });
  }
  if (!continuing && (draft?.confirmed?.version_uuid !== uuid || draft.revision !== revision)) throw codingErrors.invalid("Execution requires the confirmed plan revision", { key: "coding.server.plan-confirm-first" });
  return confirmedPlan(context, sessionId, revision, { version_uuid: uuid });
}

export function planMaterial(plan: CodingPlanDraft | CodingFixedPlan): AgentTextMaterial {
  if (!plan.confirmed) throw codingErrors.invalid("Plan version is unconfirmed", { key: "coding.server.plan-confirm-version" });
  const ref = plan.confirmed;
  const material = { material_id: ref.version_uuid, source_version_uuid: ref.version_uuid,
    subject: { kind: "coding_plan", id: plan.source.session_id }, read_revision: String(plan.revision), title: plan.content.title,
    ...codingData("confirmed_plan", { revision: plan.revision, ...plan.content, grants_permissions: false, steps_verified: false }) };
  return planTextMaterial(material);
}
