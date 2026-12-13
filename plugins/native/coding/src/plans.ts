import { joinMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { codingData, taskFields, noticeFields, type CodingTask } from "./model-data.js";
import { codingArtifacts } from "./artifacts.js";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { roundRequest, roundTaskText, type CodingRunView } from "./rounds.js";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { planTextMaterial, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLAN_SCHEMA_VERSION, CODING_PLAN_TYPE } from "./artifacts.js";
import { parseCodingPlan, parseSubmittedPlan, type CodingPlanContent } from "./plan-content.js";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { codingFailure, codingLocalFailure } from "./words.js";

export interface CodingPlanDraft {
  revision: number;
  content: CodingPlanContent;
  source: CodingTask & { session_id: string; run_id: string; workspace_path: string };
  confirmed: ArtifactReference | null;
}
/** A confirmed fact can travel; the planning Runtime's directory and authority cannot. */
export type CodingFixedPlan = Omit<CodingPlanDraft, "source"> & {
  source: Omit<CodingPlanDraft["source"], "workspace_path">;
};
export function portableCodingPlan(draft: CodingPlanDraft): Omit<CodingFixedPlan, "confirmed"> {
  return { revision: draft.revision, content: draft.content,
    source: { session_id: draft.source.session_id, run_id: draft.source.run_id, task: draft.source.task, ...noticeFields(draft.source.material_notice_offsets) } };
}
/**
 * The task a plan serves. A plan worked out over several planning rounds belongs to the request that started them;
 * what was said in later planning rounds is kept as notes, named as such: nothing checked that the plan took each one up
 * (specs/ai-input-receipts G14). A resumed round adds nothing of its own. `chain` runs oldest first and ends with the
 * round the proposal came from.
 */
export function planTask(chain: readonly CodingRunView[]): CodingTask {
  const [root, ...later] = chain;
  const notes = later.filter(run => !run.round?.continues).map(run => roundRequest(run).trim()).filter(Boolean);
  const original = roundTaskText(root!);
  return taskFields(notes.length ? joinMaterialText(original, "\n\n", codingData("planning_notes", notes)) : original);
}
export function planFromRun(sessionId: string, run: CodingRunView, earlier: readonly CodingRunView[] = []): Omit<CodingPlanDraft, "revision" | "confirmed"> {
  if (run.phase !== "completed" || run.frozen.role_id !== "planner") throw codingLocalFailure("coding.server.plan-wait-turn", "请等待规划轮次完成，再查看提案");
  if (!run.frozen.directory) throw codingLocalFailure("coding.server.plan-need-workspace", "代码计划需要原授权工作区");
  const content = parseSubmittedPlan(run);
  if (!content) throw codingLocalFailure("coding.server.plan-answer-invalid", "规划轮次没有提交有效计划");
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
    || record.lifecycle_state !== "active") throw codingLocalFailure("coding.server.plan-confirmed-unreadable", "确认计划不可读，请重新查看原计划");
  const plan = record.payload as Omit<CodingFixedPlan, "confirmed"> | null;
  if (!plan || !Number.isSafeInteger(plan.revision) || plan.revision < 1 || (revision !== undefined && revision !== plan.revision)
    || record.artifact_id !== planLine(sessionId, plan.revision) || plan.source?.session_id !== sessionId || typeof plan.source?.run_id !== "string" || !plan.source.run_id
    || typeof plan.source.task !== "string" || Object.keys(plan.source).some(key => !["run_id", "session_id", "task", "material_notice_offsets"].includes(key))
    || Object.keys(plan).sort().join() !== "content,revision,source") throw codingLocalFailure("coding.server.plan-source-mismatch", "计划来源与当前会话不一致");
  const content = parseCodingPlan(plan.content);
  if (content.blockers) throw codingLocalFailure("coding.server.plan-blocked", "计划仍有未解决阻塞");
  return { ...plan, content, confirmed: { version_uuid: record.version_uuid } };
}
/** The client pins the confirmed plan when starting or queuing work. A draft revision only guards against stale edits. */
export function planForExecution(context: PluginStartContext, sessionId: string, body: Record<string, unknown>, draft: CodingPlanDraft | null, continuing: boolean) {
  const revision = body.plan_revision, uuid = body.plan_version_uuid;
  if (!continuing && revision === undefined && uuid === undefined) return null;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || !isUuid(uuid) || !["execute", "parallel"].includes(String(body.intent))) {
    throw codingFailure(continuing ? "coding.server.continue-plan" : "coding.server.plan-confirm-first");
  }
  if (!continuing && (draft?.confirmed?.version_uuid !== uuid || draft.revision !== revision)) throw codingFailure("coding.server.plan-confirm-first");
  return confirmedPlan(context, sessionId, revision, { version_uuid: uuid });
}

export function planMaterial(plan: CodingPlanDraft | CodingFixedPlan): AgentTextMaterial {
  if (!plan.confirmed) throw codingLocalFailure("coding.server.plan-confirm-version", "请先确认这个计划版本");
  const ref = plan.confirmed;
  const material = { material_id: ref.version_uuid, source_version_uuid: ref.version_uuid,
    subject: { kind: "coding_plan", id: plan.source.session_id }, read_revision: String(plan.revision), title: plan.content.title,
    ...codingData("confirmed_plan", { revision: plan.revision, ...plan.content, grants_permissions: false, steps_verified: false }) };
  return planTextMaterial(material);
}
