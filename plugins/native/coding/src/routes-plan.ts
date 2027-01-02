import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, agentRoundOver, type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLAN_SCHEMA_VERSION, CODING_PLAN_TYPE } from "./artifacts.js";
import { artifactReferenceOf, workspaceFileReader } from "./materials.js";
import { changePlan, liveSteps, type CodingPlanChange, type CodingPlanCode, type CodingPlanContent } from "./plan-content.js";
import { confirmedPlan, PLAN_DRAFT_MATERIAL, planFromRun, planLine, portableCodingPlan, type CodingFixedPlan, type CodingPlanDraft } from "./plans.js";
import { type CodingActivation, selected } from "./route-activation.js";
import { bodyOf, codingActionControl, codingActions, type CodingBeforeWrite } from "./route-entry.js";
import { withRound } from "./rounds.js";
import type { CodingExecution } from "./routes.js";
import { text } from "./run-inputs.js";
import type { CodingSessionRecord } from "./store.js";
import { codingErrors } from "./words.js";

/** Coding's plan: taking in what a planning round wrote, what the person changes of it, the code it names, and the version a round runs. */

const planErrors = defineErrorCodes("coding", { plan_origin_unavailable: "unavailable", plan_started: "conflict" });
const alreadyStarted = () => planErrors.plan_started("The plan has been started", { key: "coding.plan.started" });
const sessionOf = (record: CodingSessionRecord) => {
  if (!record.runtime_session_id) throw planErrors.plan_origin_unavailable("Original planning run is unavailable on this device", { key: "coding.error.plan-origin-unavailable" });
  return { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
};

/** A plan runs once: this is where the round that runs it is kept, by the planning round that wrote it. Kept on this device alone, so a plan written back from another device does not read as new. */
export const planStartKey = (plan: Pick<CodingPlanDraft, "source">) => `plan-start:${plan.source.session_id}:${plan.source.run_id}`;
/** Marks a start as begun until its round is recorded under the same key. */
export const PLAN_STARTING = "starting";

/** The round that runs this plan on this device; none until one was started. A start cut off before its round was recorded (a crash, a withdrawn grant) may still have started: the session's own rounds say. */
export async function roundOfPlan(a: CodingActivation, record: CodingSessionRecord, plan: Pick<CodingPlanDraft, "source">, beforeWrite: CodingBeforeWrite): Promise<AgentRunRef | undefined> {
  const kept = a.context.services!.storage!.get(planStartKey(plan));
  if (!kept || !record.runtime_session_id) return undefined;
  const session = sessionOf(record);
  if (kept !== PLAN_STARTING) return { session_id: session.session_id, run_id: kept };
  const { runs } = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
  for (const ref of [...runs].reverse()) {
    const source = (await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref])).frozen.execution_plan?.source;
    if (source && confirmedPlan(a.context, record.session_id, undefined, source).source.run_id === plan.source.run_id) return ref;
  }
  return undefined;
}

/** The planning round that wrote the plan. Only its own record on this device says where the plan may run and whose code it names; a plan that came from another device brings neither. */
export async function planningRound(a: CodingActivation, record: CodingSessionRecord, plan: Pick<CodingPlanDraft, "source">, beforeWrite: CodingBeforeWrite): Promise<AgentRunView> {
  const session = sessionOf(record), actions = codingActions(a.context, beforeWrite);
  const origin = (await actions.invoke(agent.readSession, [session])).runs.find(ref => ref.run_id === plan.source.run_id);
  const run = origin && await actions.invoke(agent.readRun, [session, origin]);
  if (!run || run.phase !== "completed" || run.frozen.role_id !== "planner" || !run.frozen.directory?.realpath_verified)
    throw planErrors.plan_origin_unavailable("Original planning run is unavailable on this device", { key: "coding.error.plan-origin-unavailable" });
  return run;
}
/** Where a planning round worked: a folder of the project, or a worktree of its output. Its record may not say which, only the folder itself (`frozen.directory`). */
export function planPlace({ frozen: { directories } }: AgentRunView): { workspace_id: string; worktree_id?: string } | undefined {
  const at = directories?.execution;
  return at && (at.kind === "folder" ? { workspace_id: at.workspace_id } : { workspace_id: directories.default, worktree_id: at.worktree_id });
}

// ── The code a plan names ──

/** What stands now where a step touches the code. `changed`: not what was there when the plan was written; `missing`: no such file, or one still to be written; `unread`: it may not be shown. */
export interface CodingPlanCodeView extends Omit<CodingPlanCode, "digest"> { readonly state: "same" | "changed" | "missing" | "unread"; readonly lines?: readonly string[] }

const digestOf = (lines: readonly string[]) => createHash("sha256").update(lines.join("\n")).digest("hex");
/** A path as the AI gave it, from the folder the round worked in. */
const segmentsOf = (path: string, directory: string): string[] | undefined => {
  try { return parseFilePath((path.startsWith(`${directory}/`) ? path.slice(directory.length + 1) : path.replace(/^\.\//u, "")).split("/")); } catch { return undefined; }
};

/** Reads each file the plan names once, where the planning round read it; a path that leads out of that folder names none. The AI named these paths, so they are read as it may read them, whoever is looking. */
function planReader(a: CodingActivation, run: AgentRunView, beforeWrite: CodingBeforeWrite) {
  const read = workspaceFileReader(a.context, codingActionControl(beforeWrite)), place = planPlace(run), directory = run.frozen.directory?.canonical_path ?? "";
  const files = new Map<string, Promise<readonly string[] | "missing" | "unread">>();
  return (path: string) => {
    const segments = segmentsOf(path, directory), key = segments?.join("/");
    if (!segments || !key) return Promise.resolve(undefined);
    const found = files.get(key) ?? (async () => {
      if (!place) return "unread" as const;
      try {
        const file = await read({ ...place, path: segments, kind: "text", named_by: "model" });
        return file.outcome === "text" ? file.text.split(/\r?\n/u) : file.outcome === "missing" ? "missing" as const : "unread" as const;
      } catch (error) { if (!(error instanceof ActionError) || error.code !== "actions.forbidden") throw error; return "unread" as const; }
    })();
    files.set(key, found);
    return found.then(file => ({ path: key, file }));
  };
}

/** The plan with its places as they stand in the files now: by the folder's own paths (one elsewhere on this computer goes no further), each range with what it holds, so a later look can say the code has changed. */
async function withCodeMarked(a: CodingActivation, run: AgentRunView, content: CodingPlanContent, beforeWrite: CodingBeforeWrite): Promise<CodingPlanContent> {
  const read = planReader(a, run, beforeWrite);
  return { ...content, steps: await Promise.all(content.steps.map(async ({ code, ...step }) => {
    const marked = (await Promise.all((code ?? []).map(async (at): Promise<CodingPlanCode[]> => {
      const found = await read(at.path), { from, to, digest: _old, ...rest } = at;
      if (!found) return [];
      const { path, file } = found;
      if (!from || !to || typeof file === "string" || from > file.length) return [{ ...rest, path, ...(from && to && file === "unread" ? { from, to } : {}) }];
      const end = Math.min(to, file.length);
      return [{ ...rest, path, from, to: end, digest: digestOf(file.slice(from - 1, end)) }];
    }))).flat();
    return marked.length ? { ...step, code: marked } : step;
  })) };
}

async function planCode(a: CodingActivation, run: AgentRunView, content: CodingPlanContent, beforeWrite: CodingBeforeWrite): Promise<Record<string, CodingPlanCodeView[]>> {
  const read = planReader(a, run, beforeWrite);
  return Object.fromEntries(await Promise.all(content.steps.filter(step => step.code).map(async step => [step.id, await Promise.all(step.code!.map(async ({ digest, ...at }): Promise<CodingPlanCodeView> => {
    const file = (await read(at.path))?.file ?? "unread";
    if (typeof file === "string") return { ...at, state: file === "missing" && digest ? "changed" : file };
    if (!at.from || !at.to) return { ...at, state: "same" };
    const lines = file.slice(at.from - 1, at.to);
    return { ...at, state: digest && digestOf(lines) !== digest ? "changed" : "same", lines };
  }))] as const)));
}

// ── Taking a plan in ──

/**
 * The plan a finished planning round wrote becomes the session's plan, once: again, or for a round before the one whose plan is there, nothing is written.
 * A round that was given the plan to revise keeps its steps' names, and what the person settled on them.
 */
export async function takePlanIn(a: CodingActivation, execution: CodingExecution, record: CodingSessionRecord, runId: string, beforeWrite: CodingBeforeWrite): Promise<CodingPlanDraft | null> {
  const session = sessionOf(record), actions = codingActions(a.context, beforeWrite), current = execution.sessions.plan(a.projectId, record.session_id);
  if (current?.source.run_id === runId) return current;
  const { runs } = await actions.invoke(agent.readSession, [session]), at = runs.findIndex(run => run.run_id === runId);
  if (at < 0) throw codingErrors.invalid("Planning round does not belong to this session", { key: "coding.server.planning-turn-elsewhere" });
  if (current && runs.findIndex(run => run.run_id === current.source.run_id) > at) return current;
  const run = withRound(a.context, await actions.invoke(agent.readRun, [session, runs[at]!]));
  // The planning rounds just before this one, back to the round that started planning, give the plan its task.
  const earlier = [];
  for (let before = at - 1; before >= 0; before--) {
    const view = await actions.invoke(agent.readRun, [session, runs[before]!]);
    if (view.frozen.role_id !== "planner") break;
    earlier.unshift(withRound(a.context, view));
  }
  const revising = run.frozen.text_materials.some(item => item.material_id === PLAN_DRAFT_MATERIAL) ? current?.content : undefined;
  const next = planFromRun(record.session_id, run, earlier, revising), content = await withCodeMarked(a, run, next.content, beforeWrite);
  await beforeWrite(); beforeWrite.assert_current();
  // Whatever plan came meanwhile stays: this one was made of the one read above.
  return execution.sessions.writePlan(beforeWrite, a.projectId, record.session_id, now => (now?.source.run_id ?? null) === (current?.source.run_id ?? null) ? { content, source: next.source } : null);
}

/** It was sent to run and waits for other work; a session may wait for something else with a plan whose start was refused. */
const isQueued = async (a: CodingActivation, record: CodingSessionRecord, plan: CodingPlanDraft) => Boolean(plan.confirmed) && await a.waits.queuedPlan(record) === plan.confirmed!.version_uuid;

/** What the page shows of the session's plan, beside the plan itself. */
export interface CodingPlanView extends Omit<CodingPlanDraft, "confirmed"> {
  /** Written on this device: it can be changed, run and compared with the code here. */
  readonly local: boolean;
  /** The round that runs it, by which its progress is read: it is changed on the task board from then on. */
  readonly run_id?: string;
  /** It was sent to run and waits for other work to end first. */
  readonly queued?: true;
  /** The document it was last saved as, and what of the plan that was made of (`planDocument`). */
  readonly document?: PlanDocument;
}
interface PlanDocument { readonly kind: string; readonly id: string; readonly title: string; readonly of: string }
const documentKey = (session: string, run: string) => `plan-document:${session}:${run}`;
const savedDocument = (a: CodingActivation, plan: CodingPlanDraft): { document?: PlanDocument } => {
  const saved = a.context.services!.storage!.get(documentKey(plan.source.session_id, plan.source.run_id));
  return saved ? { document: JSON.parse(saved) as PlanDocument } : {};
};

/** The plan as the page shows it. `runs`: the session's rounds on this device. */
export async function planView(a: CodingActivation, record: CodingSessionRecord, plan: CodingPlanDraft | null, runs: readonly AgentRunRef[], beforeWrite: CodingBeforeWrite): Promise<CodingPlanView | null> {
  if (!plan) return null;
  const run = await roundOfPlan(a, record, plan, beforeWrite);
  return { revision: plan.revision, content: plan.content, source: plan.source, local: runs.some(ref => ref.run_id === plan.source.run_id), ...(run ? { run_id: run.run_id } : await isQueued(a, record, plan) ? { queued: true as const } : {}), ...savedDocument(a, plan) };
}

/** The plan a planning round starts from: the session's, while it was written here and nothing runs it. */
export async function planToReviseNow(a: CodingActivation, execution: CodingExecution, record: CodingSessionRecord, beforeWrite: CodingBeforeWrite): Promise<CodingPlanDraft | null> {
  const plan = record.runtime_session_id ? execution.sessions.plan(a.projectId, record.session_id) : null;
  if (!plan || await roundOfPlan(a, record, plan, beforeWrite)) return null;
  const { runs } = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [sessionOf(record)]);
  return runs.some(run => run.run_id === plan.source.run_id) ? plan : null;
}

/** The plan on the page, fixed as the version a round runs; refused when it changed after the person looked at it, or when nothing of it is left to do. */
export async function planToStart(a: CodingActivation, execution: CodingExecution, record: CodingSessionRecord, revision: unknown, beforeWrite: CodingBeforeWrite): Promise<CodingFixedPlan> {
  const { context, projectId } = a, draft = execution.sessions.plan(projectId, record.session_id);
  if (!draft || draft.revision !== revision) throw codingErrors.invalid("Plan changed before it was run", { key: "coding.server.plan-changed-view" });
  if (!liveSteps(draft.content).length) throw codingErrors.invalid("Plan has no step left to do", { key: "coding.plan.none-left" });
  if (draft.confirmed) return confirmedPlan(context, record.session_id, draft.revision, draft.confirmed);
  await planningRound(a, record, draft, beforeWrite);
  const line = planLine(record.session_id, draft.revision), items = context.services!.processItems!, payload = JSON.parse(JSON.stringify(portableCodingPlan(draft)));
  await beforeWrite(); beforeWrite.assert_current();
  const { version_uuid } = items.head(line) ?? items.record({ artifact_id: line, version: 1, artifact_type_id: CODING_PLAN_TYPE, schema_version: CODING_PLAN_SCHEMA_VERSION,
    content: { kind: "inline", payload }, metadata: { title: draft.content.title, session_id: record.session_id, run_id: draft.source.run_id } }).artifact;
  const fixed = confirmedPlan(context, record.session_id, draft.revision, { version_uuid });
  if (!isDeepStrictEqual(fixed, { ...payload, confirmed: { version_uuid } })) throw codingErrors.invalid("Fixed plan differs from the plan on the page", { key: "common.error.invalid" });
  await execution.sessions.fixPlan(beforeWrite, projectId, record.session_id, fixed);
  return fixed;
}

/** The plan of an earlier planning round, as it was when it ran, or as it was written where it never did. */
async function planOfRound(a: CodingActivation, record: CodingSessionRecord, runId: string, beforeWrite: CodingBeforeWrite): Promise<CodingPlanView> {
  const session = sessionOf(record), actions = codingActions(a.context, beforeWrite), ran = await roundOfPlan(a, record, { source: { session_id: record.session_id, run_id: runId, task: "" } }, beforeWrite);
  if (ran) {
    const source = (await actions.invoke(agent.readRun, [session, ran])).frozen.execution_plan?.source;
    if (source) { const { confirmed: _fixed, ...plan } = confirmedPlan(a.context, record.session_id, undefined, source); return { ...plan, local: true, run_id: ran.run_id }; }
  }
  const run = withRound(a.context, await actions.invoke(agent.readRun, [session, { session_id: session.session_id, run_id: runId }]));
  return { revision: 0, ...planFromRun(record.session_id, run), local: true };
}

/** The person changes the plan while nothing else is writing it: not while a send is under way, a planning round is at it, or a round runs it. */
async function openToChange(a: CodingActivation, record: CodingSessionRecord, plan: CodingPlanDraft, beforeWrite: CodingBeforeWrite): Promise<void> {
  const { latest_run } = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [sessionOf(record)]);
  if (latest_run?.frozen.role_id === "planner" && !agentRoundOver(latest_run)) throw codingErrors.invalid("The plan is being written", { key: "coding.server.busy-plan-adjust" });
  if (await isQueued(a, record, plan) || await roundOfPlan(a, record, plan, beforeWrite)) throw alreadyStarted();
  await planningRound(a, record, plan, beforeWrite);
}

/** The plan routes of one activation. */
export const planRoutes = (a: CodingActivation): PluginRouteBinding[] => [
  a.route("coding.read-plan", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), { version_uuid, revision: asked, run_id } = request.query ?? {};
    if (version_uuid !== undefined || asked !== undefined) {
      const revision = asked === undefined ? undefined : Number(asked);
      if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) throw codingErrors.invalid("Invalid plan revision", { key: "common.error.invalid" });
      return { plan: confirmedPlan(a.context, record.session_id, revision, artifactReferenceOf({ version_uuid })), fixed: true };
    }
    const plan = execution.sessions.plan(a.projectId, record.session_id);
    if (run_id !== undefined && run_id !== plan?.source.run_id) return { plan: await planOfRound(a, record, text(run_id, "coding.field.run", 200), beforeWrite) };
    const runs = record.runtime_session_id ? (await codingActions(a.context, beforeWrite).invoke(agent.readSession, [sessionOf(record)])).runs : [];
    return { plan: await planView(a, record, plan, runs, beforeWrite) };
  }),
  // What stands now where the plan touches the code, read when the page opens it.
  a.route("coding.plan-code", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), plan = execution.sessions.plan(a.projectId, record.session_id);
    if (!plan || plan.source.run_id !== request.query?.run_id) throw codingErrors.invalid("Another plan took its place", { key: "coding.server.plan-changed-view" });
    return { code: await planCode(a, await planningRound(a, record, plan, beforeWrite), plan.content, beforeWrite) };
  }),
  // The platform made a document of the plan for the person. Where it is, and what it was made of, is all that is kept: each goes its own way from there.
  a.route("coding.plan-document", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), body = bodyOf(request), plan = execution.sessions.plan(a.projectId, record.session_id);
    if (!plan || plan.source.run_id !== body.run_id) throw codingErrors.invalid("Another plan took its place", { key: "coding.server.plan-changed-view" });
    const document: PlanDocument = { kind: text(body.kind, "coding.field.plan-step", 80), id: text(body.id, "coding.field.plan-step", 200), title: plan.content.title, of: text(body.of, "coding.field.plan-step") };
    await beforeWrite(); beforeWrite.assert_current();
    a.context.services!.storage!.set(documentKey(record.session_id, plan.source.run_id), JSON.stringify(document));
    return { document };
  }),
  // The person changes one thing of the plan, or its planning round is taken in where nothing was at hand when it ended.
  a.route("coding.change-plan", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), body = bodyOf(request), runId = text(body.run_id, "coding.field.run", 200), change = body.change as CodingPlanChange | undefined;
    const notStarting = () => { if (a.busy.has(record.session_id)) throw codingErrors.invalid("Cannot edit a plan while a round is starting", { key: "coding.server.busy-plan-adjust" }); };
    notStarting();
    const plan = change ? execution.sessions.plan(a.projectId, record.session_id) : await takePlanIn(a, execution, record, runId, beforeWrite);
    const replaced = () => codingErrors.invalid("Another plan took its place", { key: "coding.server.plan-changed-view" });
    if (!plan || plan.source.run_id !== runId) throw replaced();
    if (!change) return { revision: plan.revision, content: plan.content };
    await openToChange(a, record, plan, beforeWrite);
    await beforeWrite(); beforeWrite.assert_current();
    // Made on the plan as it is inside the write, so changes that come close together all land; a round started meanwhile is still refused.
    const next = await execution.sessions.writePlan(beforeWrite, a.projectId, record.session_id, now => {
      if (now?.source.run_id !== runId) throw replaced();
      const started = a.context.services!.storage!.get(planStartKey(now));
      if (started && started !== PLAN_STARTING) throw alreadyStarted();
      return { content: changePlan(now.content, change), source: now.source };
    }, notStarting);
    return { revision: next!.revision, content: next!.content };
  }),
];
