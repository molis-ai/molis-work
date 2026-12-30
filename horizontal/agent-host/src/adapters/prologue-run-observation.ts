import { actionSubjectKey, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ModelEvent, ModelRequestObserved, PrologueErrorCode } from "@prologue/sdk";
import { actionOfSource, type AgentRoundSkill, type AgentRunRef, type AgentRunView, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { RunDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { WORKSPACE_FILE_SUBJECT_KIND, workspaceFileSubjectId } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { MODEL_PROVIDER_REASONS } from "@molis-ai/molis-work-contracts/services/models";
import type { ObservationDetail, ObservationEvidenceInput, ObservationFactInput, ObservationFailureClass, ObservationOutcome, ObservationRecorder, ObservationSubject } from "@molis-ai/molis-work-contracts/services/observation";
import { skillRefKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { GATEWAY_TOOLS } from "../gateway-prompts.js";
import { modelFailureReason, promptIncludesCache, type ModelFailureFacts, type PrologueUsageReceipt } from "../inference.js";
import { actionToolRefs } from "./prologue-action-tools.js";
import type { PrologueModelConfiguration } from "./prologue-node-kit.js";
import { normalizeWritePath } from "./prologue-stream-state.js";
import type { PrologueEvent } from "./prologue-stream.js";

/** Why a kind of runtime event makes no work record. */
interface NotRecorded { readonly not_recorded: string }

const not = <const Reason extends string>(not_recorded: Reason): { readonly not_recorded: Reason } => ({ not_recorded });

/**
 * Every kind of event the runtime can send of a round, and whether the round's work records keep it (63-1). The list is the SDK's own type: a
 * runtime with a new kind of event does not compile here until someone decides what becomes of it, so none is ever dropped unnoticed. The
 * recorder has exactly one handler for each `recorded` kind (`prologue-run-observation.ts`).
 */
export const RUN_EVENT_RECORDING = {
  prompt: "recorded",
  "text-delta": "recorded",
  "reasoning-delta": "recorded",
  "tool-call": "recorded",
  "tool-result": "recorded",
  "usage-recorded": "recorded",
  "compaction-usage-recorded": "recorded",
  "compaction-started": "recorded",
  compacted: "recorded",
  "compaction-skipped": "recorded",
  "compaction-failed": "recorded",
  "compaction-cancelled": "recorded",
  "memory-recalled": "recorded",
  "memory-context": "recorded",
  "context-truncated": "recorded",
  "history-projected": "recorded",
  "steer-applied": "recorded",
  "steer-read": "recorded",
  "steer-withdrawn": "recorded",
  "awaiting-approval": "recorded",
  "awaiting-input": "recorded",
  "pending-settled": "recorded",
  "pending-expired": "recorded",
  "pending-cancelled": "recorded",
  "retry-waiting": "recorded",
  fallback: "recorded",
  "model-switched": "recorded",
  "model-response-repair": "recorded",
  "repeat-noticed": "recorded",
  "inbound-flagged": "recorded",
  tripped: "recorded",
  "effect-unknown": "recorded",
  "turn-changes": "recorded",
  "subagent-started": "recorded",
  "subagent-ended": "recorded",
  "handed-off": "recorded",
  "objective-checked": "recorded",
  "agent-control": "recorded",
  "run-recovered": "recorded",
  completed: "recorded",
  failed: "recorded",
  cancelled: "recorded",
  // The running snapshot of a call whose final receipt is `usage-recorded`; counting it too would charge the call twice.
  usage: not("preview_of_the_receipt"),
  // The model the provider says it was is on the call's own receipt (`reported_model`).
  "model-reported": not("kept_by_the_receipt"),
  // Which of the opening texts and memories are said this time: the round's start lists them, and recall has a record of its own.
  "opening-told": not("kept_by_the_round_start"),
  // A nudge of the runtime's own to the model: what it is about has an event of its own (the goal's check, the repeat, the cut answer).
  "runtime-said": not("kept_by_the_event_it_follows"),
  // What the tool gave back, with the same call number, is the record.
  "tools-found": not("kept_by_the_tool_result"),
  "command-receipt": not("kept_by_the_tool_result"),
  // Skills reach a round through the platform's catalog, which records each stage itself (`skill-catalog.ts`).
  "skill-invoked": not("kept_by_the_skill_catalog"),
  // Drawn while something runs; what it came to is the tool's result.
  "tool-generation": not("display_only"),
  "command-progress": not("display_only"),
  // The model's own list says what it plans, and decides and proves nothing.
  "todo-changed": not("display_only"),
  // A frame the runtime itself did not understand: it keeps the frame, and there is no fact to state.
  unknown: not("not_understood_by_the_runtime"),
} as const satisfies Readonly<Record<ModelEvent["type"], "recorded" | NotRecorded>>;

export type RecordedRunEvent = { [Type in keyof typeof RUN_EVENT_RECORDING]: (typeof RUN_EVENT_RECORDING)[Type] extends "recorded" ? Type : never }[keyof typeof RUN_EVENT_RECORDING];

/** The sort of each runtime code a tool or a round commonly ends on. The table is of codes, never of words; one not here is `unclassified`. */
const RUNTIME_CLASSES: Readonly<Partial<Record<PrologueErrorCode, ObservationFailureClass>>> = {
  TOOL_ARGUMENTS_INVALID: "invalid", PATCH_APPLY_FAILED: "invalid", UI_ACTION_INVALID: "invalid", MCP_PROMPT_ARGUMENTS_INVALID: "invalid",
  AGENT_TOOL_NOT_ALLOWED: "forbidden", POLICY_DENIED: "forbidden", COMMAND_DENIED: "forbidden", EFFECT_NOT_AUTHORIZED: "forbidden", ROOT_PATH_DENIED: "forbidden",
  ROOT_PATH_PROTECTED: "forbidden", WORKSPACE_NOT_TRUSTED: "forbidden", WORKSPACE_SECRET_DETECTED: "forbidden", NETWORK_TARGET_DENIED: "forbidden",
  NETWORK_CHANNEL_DENIED: "forbidden", UI_ACTION_DENIED: "forbidden", UI_OBSERVATION_DENIED: "forbidden", MEMORY_SCOPE_DENIED: "forbidden", TASKBOARD_ACCESS_DENIED: "forbidden",
  TOOL_UNKNOWN: "not_found", HOST_CAPABILITY_MISSING: "not_found", ROOT_NOT_FOUND: "not_found", SUBAGENT_NOT_FOUND: "not_found", MEMORY_NOT_FOUND: "not_found",
  PATCH_BASE_CHANGED: "conflict", WORKSPACE_NOT_OBSERVED: "conflict", UI_OBSERVATION_STALE: "conflict", TASKBOARD_STALE_GENERATION: "conflict", TASKBOARD_CONFLICT: "conflict",
  WORKSPACE_TOO_LARGE: "too_large", RESOURCE_LIMIT_EXCEEDED: "too_large", MCP_RESOURCE_TOO_LARGE: "too_large",
  TOOL_TIMEOUT: "timeout", HOOK_TIMED_OUT: "timeout",
  CANCELLED: "cancelled", RUN_INTERRUPTED: "cancelled",
  TOOL_UNAVAILABLE: "unavailable", MCP_NOT_CONNECTED: "unavailable", STORAGE_UNAVAILABLE: "unavailable", RESOURCE_CAPACITY_FULL: "unavailable", EFFECT_PAUSED_FOR_RECONCILE: "unavailable",
  MCP_CALL_FAILED: "upstream",
  TOOL_FAILED: "internal", COMMAND_FAILED: "internal", GUARDRAIL_FAILED: "internal",
  // It was sent and its answer was lost: saying only "failed" would invite doing it again.
  EFFECT_RECONCILE_REQUIRED: "outcome_unknown", STORAGE_RECONCILE_REQUIRED: "outcome_unknown",
};

/** What sort of failure a runtime's, a model's or the platform's structured code is. Never read from a message. */
export function runtimeFailureClass(code: string, facts?: ModelFailureFacts): ObservationFailureClass {
  const model = modelFailureReason(code, facts);
  if (model) return MODEL_PROVIDER_REASONS[model];
  return (Object.hasOwn(RUNTIME_CLASSES, code) ? RUNTIME_CLASSES[code as PrologueErrorCode] : undefined) ?? platformErrorKind(code) ?? "unclassified";
}

/** A receipt's numbers with where each came from: one the provider never gave is `unknown` and has no number, not a zero. */
export function usageFactDetail(receipt: PrologueUsageReceipt): ObservationDetail {
  const detail: Record<string, number | string | boolean> = {};
  for (const [key, count] of [["input_tokens", receipt.input], ["output_tokens", receipt.output], ["cache_read_tokens", receipt.cacheRead], ["cache_write_tokens", receipt.cacheWrite]] as const) {
    detail[`${key}_source`] = count.source;
    if (count.source !== "unknown" && count.tokens !== undefined) detail[key] = count.tokens;
  }
  if (receipt.promptIncludesCache !== undefined) detail.prompt_includes_cache = receipt.promptIncludesCache;
  const { cost } = receipt;
  detail.cost_source = cost.source;
  if (cost.source !== "unknown" && cost.amount !== undefined && cost.currency) { detail.cost = cost.amount; detail.currency = cost.currency; }
  return detail;
}

const text = (role: string, body: string, media_type = "text/plain"): ObservationEvidenceInput => ({ role, ref: { kind: "content", media_type, text: body } });

const kept = (role: string): ObservationEvidenceInput => ({ role, ref: { kind: "missing", reason: "by_rule" } });

/** The Assistant's fixed tools that call the action their input names; its other fixed tools look things up, offer or talk. */
export const CALLING_TOOLS: ReadonlySet<string> = new Set([GATEWAY_TOOLS.read, GATEWAY_TOOLS.change, GATEWAY_TOOLS.direct]);

const PROVIDER_ID_LIMIT = 512;

/** The action a gateway tool was asked to call, where what the model wrote is an identity at all: what was asked for, not proof that it was called. */
function askedFor(input: Record<string, unknown> | undefined): ObservationDetail {
  const { provider_id, capability_id } = input ?? {};
  // Match `packages/contracts/src/platform/actions.ts` provider ids (`system.connectors#mcp:<id>`, `<plugin>#mcp:<id>`): non-empty printable, no whitespace or control chars.
  const isProvider = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= PROVIDER_ID_LIMIT && !/[\s\p{Cc}]/u.test(value);
  const isCapability = (value: unknown): value is string => typeof value === "string" && value.length <= PROVIDER_ID_LIMIT && /^[\w.:-]+$/u.test(value);
  return isProvider(provider_id) && isCapability(capability_id) ? { provider_id, capability_id } : {};
}

/** A code and its sort, and never the message (S-18). */
const failed = (code: string | undefined): ObservationDetail => code === undefined ? {} : { code, failure_class: runtimeFailureClass(code) };

/** What the round was sent at its start, as the Host froze it: the task, each prompt body, each Skill's body and each text material. */
export interface RunObservationStart {
  readonly task: string;
  readonly prompts: readonly { readonly prompt_id: string; readonly body: string }[];
  readonly skills: readonly AgentRoundSkill[];
  /** Skills offered to the round at start (role skills / catalog offers), emitted with `run_id` once the run exists. */
  readonly offered_skills?: readonly Pick<AgentRoundSkill, "ref">[];
  readonly materials: readonly AgentTextMaterial[];
}

/** A round's two ways in: the events it streams, and each model request it sent. */
export interface RoundObserver {
  readonly event: (event: PrologueEvent) => void;
  /** `parent`: the run that dispatched the subagent which sent it; absent for the round's own request. */
  readonly request: (request: ModelRequestObserved, parent?: string) => void;
}

// Observation subjects use the same owner/skill key as the definitions catalog.
const skillSubject = ({ ref }: Pick<AgentRoundSkill, "ref">) => ({ id: skillRefKey(ref) });

/**
 * The files a turn wrote, named as the project's files are everywhere else, each with the digest of what it now holds. A worktree is a checkout of
 * the default folder, so its file is that folder's file by the same path; the record says beside it which worktree the round wrote in. A round
 * whose folder is not one of the project's, or a path outside it, names none: the paths are in the evidence.
 */
function changedFiles(directories: RunDirectories | undefined, changes: readonly { readonly path: string; readonly digest: string }[]): ObservationSubject[] {
  if (!directories) return [];
  const { execution } = directories, folder = execution.kind === "folder" ? execution.workspace_id : directories.default;
  return changes.flatMap(({ path, digest }) => {
    const parts = normalizeWritePath(path).split("/");
    return parts[0] === "" || parts[0] === ".." ? [] : [{ kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(folder, parts), version: digest }];
  });
}

/** An error page is an answer too: the request was sent and refused, so what the Host saw is not a success. */
function requestOutcome(request: ModelRequestObserved): ObservationOutcome {
  if (request.status === "not-dispatched") return "no_action";
  if (request.status === "dispatched-or-unknown") return "unknown";
  return request.httpStatus !== undefined && request.httpStatus >= 400 ? "failed" : "succeeded";
}

const SUBAGENT_END: Readonly<Record<string, ObservationOutcome>> = { completed: "succeeded", failed: "failed", cancelled: "cancelled" };

const CONTEXT_OUTCOME = { "not-dispatched": "no_action", "dispatched-or-unknown": "unknown", "response-observed": "succeeded" } as const satisfies Record<string, ObservationOutcome>;

/** The runtime's own check of a standing objective: a word about the round, never proof that the work was delivered. */
const OBJECTIVE_OUTCOME = { met: "succeeded", stalled: "failed", park: "waiting", continue: "no_action" } as const satisfies Record<string, ObservationOutcome>;

/** An interrupted round was closed by the person after checking: how many operations it had left, and of how many the outcome stays unknown. */
const recoveredFact = (event: ModelEvent & { readonly type: "run-recovered" }): Omit<ObservationFactInput, "work" | "subjects"> => ({
  fact: "agent.run", outcome: "succeeded", stage: "recovered", occurred_at: new Date(event.atMs).toISOString(),
  detail: { operations: event.operations.length, unknown_operations: event.operations.filter(operation => operation.outcome === "unknown").length, questions: event.questions?.length ?? 0 },
  evidence: event.operations.length ? [text("operations", JSON.stringify(event.operations.map(({ effect_id, kind, outcome }) => ({ effect_id, kind, outcome }))), "application/json")] : [],
});

/**
 * Close the records of a round whose Host stopped in the middle of it. Nobody follows such a round, so its recovery and its end are read from
 * the ledger once the person closed it; what it did before is on record already, and nothing of it is written again.
 */
export function recordRecoveredRun(recorder: ObservationRecorder, ref: AgentRunRef, events: readonly ModelEvent[]): void {
  const latest = [...events].reverse(), recovered = latest.find(event => event.type === "run-recovered"), failure = latest.find(event => event.type === "failed");
  const work = { run_id: ref.run_id }, subjects = [{ kind: "agent_session", id: ref.session_id }];
  if (recovered) recorder.record({ ...recoveredFact(recovered), work, subjects });
  if (failure) recorder.record({ fact: "agent.run", outcome: "failed", stage: "ended", work, subjects, detail: failed(failure.error.code) });
}

/** Compacting a conversation between its rounds, as work records: what it cost and how it ended. It belongs to the conversation, not to a round. */
export function recordIdleCompaction(recorder: ObservationRecorder | undefined, session_id: string, model: { provider: string; model_id: string },
  outcome: "compacted" | "nothing" | "failed", receipts: readonly { callId: string; receipt: PrologueUsageReceipt }[], code?: string): void {
  if (!recorder) return;
  const subjects = [{ kind: "agent_session", id: session_id }];
  for (const { callId, receipt } of receipts) {
    const detail = usageFactDetail(receipt);
    recorder.record({ fact: "agent.usage", outcome: "succeeded", stage: "compaction", subjects, conditions: { model },
      detail: { ...detail, ...(detail.prompt_includes_cache === undefined ? { prompt_includes_cache: promptIncludesCache(model.provider) } : {}), model_call_id: callId } });
  }
  recorder.record({ fact: "agent.compaction", outcome: outcome === "compacted" ? "succeeded" : outcome === "nothing" ? "no_action" : code === "CANCELLED" ? "cancelled" : "failed",
    stage: "ended", subjects, detail: outcome === "failed" ? failed(code) : {} });
}

type Handlers = { readonly [Type in RecordedRunEvent]: (event: ModelEvent & { readonly type: Type }) => void };
type PutFact = (input: ObservationFactInput) => void;
type RecordFact = (fact: string, outcome: ObservationOutcome, more?: Omit<ObservationFactInput, "fact" | "outcome" | "work" | "subjects">) => void;

interface RunObservationContext {
  readonly ref: AgentRunRef;
  readonly frozen: AgentRunView["frozen"];
  readonly work: { readonly run_id: string };
  readonly subjects: readonly ObservationSubject[];
  readonly conditions: {
    readonly prompts: readonly { readonly key: string; readonly hash: string }[];
    readonly skills: readonly { readonly id: string }[];
    readonly model: { readonly provider: string; readonly model_id: string };
  };
  readonly put: PutFact;
  readonly record: RecordFact;
  readonly sentTo: Map<string, { provider: string; model_id: string }>;
  readonly receipts: Set<string>;
}

/**
 * What a material is the text of, at the version read. One that names no source but repeats a single thing (what the person gave the Assistant, the object
 * they had open) is of that; a list only names things, and what an action listed or how a Skill says to work is no object of theirs.
 */
function sourcesOf({ material_ref, read_revision, source_version_uuid, lists, quotes = [] }: AgentTextMaterial): ObservationSubject[] {
  if (material_ref) return [{ kind: material_ref.subject.kind, id: material_ref.subject.id, ...(read_revision !== undefined ? { version: read_revision } : {}) }];
  if (source_version_uuid !== undefined) return [{ kind: "artifact", id: source_version_uuid }];
  const [quote, ...others] = lists ? [] : quotes;
  if (!quote || others.length || quote.pin.mode !== "current" || !quote.pin.read_revision || actionOfSource(quote)) return [];
  const { subject: { kind, id }, pin } = quote;
  // Read by its size alone, it has no version to name.
  return [{ kind, id, ...(pin.read_revision.startsWith("size:") ? {} : { version: pin.read_revision }) }];
}

function recordRunStartFacts(ctx: RunObservationContext, start: RunObservationStart): void {
  const { frozen, work, subjects, conditions, put, record } = ctx;
  record("agent.run", "succeeded", { stage: "started", conditions: { ...conditions, tools: [...frozen.host_tools] }, evidence: [text("task", start.task)],
    detail: { role_id: frozen.role_id, execution: frozen.execution } });
  // The bodies in force are kept here because their owners keep only the current one (D1): what the model was told, not what it says now.
  if (start.prompts.length) record("agent.instructions", "succeeded", { conditions: { prompts: conditions.prompts }, evidence: start.prompts.map(prompt => text(`prompt:${prompt.prompt_id}`, prompt.body)) });
  // The materials the Host put into the round: the very text the model could read, and where each came from at the version read.
  const sources = [...new Map(start.materials.flatMap(sourcesOf).map(source => [actionSubjectKey(source), source])).values()];
  const materials = [...start.materials.map(item => text(`material:${item.material_id}`, item.text)),
    ...(frozen.image_materials ?? []).map((item): ObservationEvidenceInput => ({ role: `image:${item.material_id}`, ref: { kind: "missing", reason: "not_obtained" } }))];
  // Too long for the window, a material stays whole and is offered by range: the model saw it only if a tool attempt read it.
  const byRange = start.materials.filter(item => item.read_by_range).length;
  if (materials.length) put({ fact: "agent.materials", outcome: "succeeded", work, subjects: [...subjects, ...sources], evidence: materials,
    detail: { text: start.materials.length, images: frozen.image_materials?.length ?? 0, ...(byRange ? { by_range: byRange } : {}) } });
  if (start.offered_skills?.length) {
    put({ fact: "agent.skill", outcome: "succeeded", stage: "offered", work,
      subjects: [...subjects, ...start.offered_skills.map(skill => ({ kind: "skill", ...skillSubject(skill) }))],
      detail: { count: start.offered_skills.length } });
  }
  for (const skill of start.skills) {
    const named = { work, subjects: [...subjects, { kind: "skill", ...skillSubject(skill) }], detail: { picked: skill.named ? "named" : "role" } };
    put({ fact: "agent.skill", outcome: "succeeded", stage: "selected", ...named });
    put({ fact: "agent.skill", outcome: "succeeded", stage: "effective", ...named, evidence: [text("body", skill.body)] });
  }
}

function recordModelRequest(ctx: RunObservationContext, sent: ModelRequestObserved, parent?: string): void {
  const { ref, frozen, work, subjects, conditions, put, sentTo } = ctx;
  const target = { provider: sent.protocol ?? conditions.model.provider, model_id: sent.model ?? frozen.model_id };
  if (sent.runId === ref.run_id) sentTo.set(sent.callId, target);
  const includesCache = sent.promptIncludesCache ?? (sent.protocol === undefined ? undefined : promptIncludesCache(sent.protocol));
  put({ fact: "agent.model_request", outcome: requestOutcome(sent), stage: sent.status,
    ...(sent.runId === ref.run_id ? { work, subjects } : { work: { run_id: sent.runId }, subjects: [{ kind: "agent_session", id: sent.sessionId }] }),
    conditions: { model: target },
    detail: { model_call_id: sent.callId, bytes: sent.body.byteLength, attachments: sent.attachments, ...(parent === undefined ? {} : { parent_run_id: parent }),
      ...(sent.ttftMs === undefined ? {} : { ttft_ms: sent.ttftMs }), ...(sent.durationMs === undefined ? {} : { duration_ms: sent.durationMs }),
      ...(sent.httpStatus === undefined ? {} : { http_status: sent.httpStatus }),
      ...(sent.prefixHash === undefined ? {} : { prompt_prefix_hash: sent.prefixHash }), ...(sent.toolsHash === undefined ? {} : { tools_hash: sent.toolsHash }),
      ...(includesCache === undefined ? {} : { prompt_includes_cache: includesCache }) },
    evidence: [sent.status === "not-dispatched" ? kept("request") : text("request", new TextDecoder().decode(sent.body), "application/json")] });
}

function recordRunUsage(ctx: RunObservationContext, flushReply: () => void, stage: "model" | "compaction",
  event: ModelEvent & { readonly type: "usage-recorded" | "compaction-usage-recorded" }): void {
  flushReply();
  if (ctx.receipts.has(`${stage}:${event.callId}`)) return;
  ctx.receipts.add(`${stage}:${event.callId}`);
  const attempt = event.type === "usage-recorded" ? event.attempt : undefined, sent = ctx.sentTo.get(event.callId);
  const target = attempt ? { provider: attempt.protocol, model_id: attempt.model } : sent;
  const detail = usageFactDetail(event.receipt);
  ctx.record("agent.usage", !attempt || attempt.outcome === "completed" ? "succeeded" : attempt.outcome, { stage, ...(target ? { conditions: { model: target } } : {}),
    detail: { ...detail, ...(detail.prompt_includes_cache === undefined && target ? { prompt_includes_cache: promptIncludesCache(target.provider) } : {}), model_call_id: event.callId,
      ...(attempt ? { attempt: attempt.sequence, attempt_kind: attempt.kind, ...(attempt.reportedModel ? { reported_model: attempt.reportedModel } : {}) } : {}),
      ...(attempt?.outcome === "failed" ? { failure_code: attempt.failure.code, failure_class: runtimeFailureClass(attempt.failure.code, { status: attempt.failure.status }) } : {}),
      ...(event.type === "usage-recorded" && event.toolCallId ? { tool_call_id: event.toolCallId } : {}) } });
}

function recordMemoryRecalled(ctx: RunObservationContext, event: ModelEvent & { readonly type: "memory-recalled" }): void {
  const injected = event.injected ?? [], retrieval = event.retrieval, cost = retrieval?.cost, recaller = cost?.recallerUsage;
  ctx.put({ fact: "agent.memory", outcome: retrieval && retrieval.outcome !== "ready" && retrieval.outcome !== "none" ? retrieval.outcome === "cancelled" ? "cancelled" : "failed" : "succeeded",
    stage: "recalled", work: ctx.work, subjects: [...ctx.subjects, ...injected.map(item => ({ kind: "memory", id: item.id, version: item.version }))],
    detail: { injected: injected.length, omitted: event.omitted?.length ?? 0, unavailable: event.unavailable?.length ?? 0, ...(retrieval ? { retrieval: retrieval.outcome } : {}),
      ...(retrieval?.errorCode ? failed(retrieval.errorCode) : {}), ...(retrieval?.attempts ? { retrieval_attempts: retrieval.attempts.length } : {}),
      ...(cost ? { recaller_calls: cost.recallerCalls, candidates: cost.candidatesExposed, cost_complete: cost.complete, ...(cost.elapsedMs === undefined ? {} : { elapsed_ms: cost.elapsedMs }) } : {}),
      ...(recaller?.inputTokens === undefined ? {} : { recaller_input_tokens: recaller.inputTokens }), ...(recaller?.outputTokens === undefined ? {} : { recaller_output_tokens: recaller.outputTokens }) },
    // Which way of looking was tried, how each ended and what it read: counts and codes, never a query or a memory's words.
    ...(retrieval?.attempts || cost ? { evidence: [text("retrieval", JSON.stringify({ attempts: retrieval?.attempts ?? [], cost: cost ?? null }), "application/json")] } : {}) });
}

function createRunEventHandlers(ctx: RunObservationContext): Handlers {
  const { work, subjects, put, record, frozen: { directories } } = ctx;
  const tools = new Map<string, { name: string; input?: Record<string, unknown> }>();
  const actionTools = actionToolRefs(ctx.frozen.action_tools ?? []);
  let reply = "", reasoning = "";
  const flushReply = () => {
    if (!reply && !reasoning) return;
    record("agent.reply", "succeeded", { evidence: [...(reply ? [text("reply", reply)] : []), ...(reasoning ? [text("reasoning", reasoning)] : [])] });
    reply = ""; reasoning = "";
  };
  const end = (outcome: ObservationOutcome, detail: ObservationDetail = {}) => { flushReply(); record("agent.run", outcome, { stage: "ended", detail }); };
  const waited = (stage: "settled" | "expired" | "cancelled", outcome: ObservationOutcome) => (event: ModelEvent & { readonly type: "pending-settled" | "pending-expired" | "pending-cancelled" }) =>
    record("agent.waiting", outcome, { stage, detail: { pending_id: event.pendingRef.id } });

  return {
    "text-delta": event => { reply += event.text ?? ""; },
    "reasoning-delta": event => { reasoning += event.text ?? ""; },
    prompt: event => {
      flushReply();
      if (!event.text) return;
      record("agent.prompt", "succeeded", { stage: event.role, evidence: [text(event.role === "system" ? "system_prompt" : "message", event.text)],
        ...(event.source || event.steerId ? { detail: { ...(event.source ? { source: event.source } : {}), ...(event.steerId ? { steer_id: event.steerId } : {}) } } : {}) });
    },
    // What the person added while it ran: taken in, read by a reply the round kept, or taken back before the model saw it.
    "steer-applied": event => record("agent.steer", "succeeded", { stage: "applied", detail: { steer_id: event.steerId } }),
    "steer-read": event => { for (const steer_id of event.steerIds) record("agent.steer", "succeeded", { stage: "read", detail: { steer_id, model_call_id: event.callId } }); },
    "steer-withdrawn": event => record("agent.steer", "cancelled", { stage: "withdrawn", detail: { steer_id: event.steerId } }),
    "tool-call": event => { flushReply(); tools.set(event.call.id, event.call as { name: string; input?: Record<string, unknown> }); },
    "tool-result": event => {
      // An action tool is recorded by the provider and capability the Host bound to its name, so concurrent and repeated calls of same-named
      // capabilities stay apart. A gateway tool names its action only in what the model wrote, so it is marked as one that calls (`calls_action`)
      // beside the identity it asked for. Either way the input and result are the exit's record's, which carries the same run and tool call number
      // (`withToolAttempt`): a success keeps them there, and a failed or refused call has them in neither record (S-18).
      const call = tools.get(event.callId), action = actionTools.get(event.name), calls = action !== undefined || CALLING_TOOLS.has(event.name);
      tools.delete(event.callId);
      const failedCall = event.outcome === "failed";
      record("agent.tool", failedCall ? "failed" : "succeeded", { stage: event.name, detail: { tool_call_id: event.callId,
        ...(failedCall ? event.errorCode ? failed(event.errorCode) : { failure_class: "unclassified" } : {}),
        ...(action ? { provider_id: action.provider_id, capability_id: action.capability_id } : calls ? { calls_action: true, ...askedFor(call?.input) } : {}) },
        // A failed call keeps neither raw input nor raw result in observation evidence (S-18 / P2-10).
        evidence: calls || failedCall ? [kept("input"), kept("result")] : [text("input", JSON.stringify(call?.input ?? {}), "application/json"), text("result", event.text ?? "")] });
    },
    "usage-recorded": event => recordRunUsage(ctx, flushReply, "model", event),
    "compaction-usage-recorded": event => recordRunUsage(ctx, flushReply, "compaction", event),
    "compaction-started": event => record("agent.compaction", "succeeded", { stage: "started", detail: event.preparation ? { preparation: event.preparation } : {} }),
    compacted: event => record("agent.compaction", "succeeded", { stage: "ended", detail: event.replaced === undefined ? {} : { replaced: event.replaced } }),
    "compaction-failed": event => record("agent.compaction", "failed", { stage: "ended", detail: failed(event.error?.code) }),
    "compaction-cancelled": () => record("agent.compaction", "cancelled", { stage: "ended" }),
    "compaction-skipped": () => record("agent.compaction", "no_action", { stage: "ended" }),
    "memory-recalled": event => recordMemoryRecalled(ctx, event),
    // Prepared says only that a request was put together; what became of that request follows under the same call number.
    "memory-context": event => {
      if (event.status === "prepared") return;
      put({ fact: "agent.memory", outcome: CONTEXT_OUTCOME[event.status], stage: "context", work,
        subjects: [...subjects, ...event.references.map(item => ({ kind: "memory", id: item.id, version: item.version }))],
        detail: { model_call_id: event.callId, tokens: event.tokens, budget_tokens: event.budgetTokens, basis: event.basis } });
    },
    // What the model was not given whole, and why: a material cut to its limit, or earlier rounds whose source could not be confirmed.
    "context-truncated": event => record("agent.materials", "succeeded", { stage: "truncated", detail: { source: event.source, chars: event.chars, limit: event.limit } }),
    "history-projected": event => record("agent.materials", "succeeded", { stage: "history_omitted", detail: { omitted: event.omitted, reason: event.reason, source_run_id: event.sourceRun.id } }),
    "awaiting-approval": event => { flushReply(); record("agent.waiting", "waiting", { stage: "approval", detail: { why: String(event.why), pending_id: event.pendingRef.id } }); },
    "awaiting-input": event => { flushReply(); record("agent.waiting", "waiting", { stage: "input", detail: { kind: event.kind, why: String(event.why), pending_id: event.pendingRef.id } }); },
    "pending-settled": waited("settled", "succeeded"),
    "pending-expired": waited("expired", "no_response"),
    "pending-cancelled": waited("cancelled", "cancelled"),
    "retry-waiting": event => record("agent.retry", "waiting", { detail: { reason: event.reason, attempt: event.attempt, wait_ms: event.waitMs, ...(event.status === undefined ? {} : { http_status: event.status }) } }),
    // The runtime went on with another model because one failed; the person choosing another is the next line.
    fallback: event => record("agent.model", "succeeded", { stage: "fallback", detail: { from: event.from, to: event.to, ...(event.callId ? { model_call_id: event.callId } : {}) } }),
    "model-switched": event => record("agent.model", "succeeded", { stage: "switched", conditions: { model: { provider: event.to.protocol, model_id: event.to.model } } }),
    "model-response-repair": event => record("agent.repair", "succeeded", { stage: event.reason }),
    tripped: event => {
      record("agent.guard", event.railFailed ? "failed" : "refused", { stage: event.stage, detail: { rail: event.rail, why: String(event.why) } });
      end("cancelled", { reason: event.type });
    },
    // Repeating itself no longer ends a round: the runtime gives the model one neutral reminder and goes on.
    "repeat-noticed": event => record("agent.guard", "succeeded", { stage: "repeat", detail: { kind: event.kind, count: event.count, ...(event.tool ? { tool: event.tool } : {}) } }),
    // Content from outside that looked like instructions: it was not stopped, and `origin` is the tool call it came from.
    "inbound-flagged": event => record("agent.guard", "succeeded", { stage: "inbound", detail: { kind: event.kind, origin: event.origin, rules: event.rules.join(",") } }),
    // Sent, and its receipt lost, somewhere in this round's tree of sessions: whether it took effect is not known until it is reconciled.
    "effect-unknown": event => put({ fact: "agent.effect", outcome: "unknown", stage: "receipt_lost", work, subjects: [...subjects, { kind: "agent_session", id: event.session.id }],
      detail: { effect_id: event.effectRef.id, effect_kind: event.effectKind, failure_class: "outcome_unknown" } }),
    "turn-changes": event => put({ fact: "agent.changes", outcome: "succeeded", work, subjects: [...subjects, ...changedFiles(directories, event.changes)],
      detail: { files: event.changes.length, ...(directories?.execution.kind === "worktree" ? { worktree_id: directories.execution.worktree_id } : {}) },
      evidence: event.changes.map(change => ({ role: change.path, ref: { kind: "owner", owner: "agent-runtime", id: change.checkpointId, version: change.digest } })) }),
    // A subagent this round dispatched: when it started and how it ended, naming its run and session (its requests carry the same run).
    "subagent-started": event => put({ fact: "agent.subagent", outcome: "succeeded", stage: "started", work, subjects: [...subjects, { kind: "agent_session", id: event.session.id }],
      detail: { child_run_id: event.run.id, ...(event.character ? { character: event.character } : {}) } }),
    "subagent-ended": event => put({ fact: "agent.subagent", outcome: SUBAGENT_END[event.state] ?? "unknown", stage: "ended", work, subjects: [...subjects, { kind: "agent_session", id: event.session.id }],
      detail: { child_run_id: event.run.id } }),
    "handed-off": event => record("agent.run", "succeeded", { stage: "handed_off", detail: { from: event.from, to: event.to, dropped: event.dropped.length } }),
    "objective-checked": event => record("agent.objective", OBJECTIVE_OUTCOME[event.status], { stage: event.status }),
    // The person (or the Host for them) held the round or let it go on; its end is a record of its own.
    "agent-control": event => record("agent.control", event.state === "running" ? "succeeded" : "waiting", { stage: event.state }),
    "run-recovered": event => put({ ...recoveredFact(event), work, subjects }),
    completed: () => end("succeeded"),
    failed: event => end("failed", failed(event.error?.code)),
    cancelled: () => end("cancelled"),
  };
}

/**
 * What one Agent round did, as work records (specs/observation-collection/contract-design.md §4, design §4「各类 AI」): the start with the
 * versions in force and the task, the prompt and Skill bodies it was sent, messages the person added while it ran, each model reply (its text and any reasoning the model
 * reported, folded per model call), the tools it used, usage with its model, compaction, memory recall, guardrails, waits and the end.
 * An action tool's input and result are the action exit's record of the same call; here it is only linked, never stored twice: both carry
 * the round's run and the tool call's number. Each request the round's loop sent is kept as the runtime handed it to the Host (`request`):
 * what the model actually received, joined to its usage by the model call's id. A compaction summary's request and an image a reply returned
 * are not among them (by rule). Which events are kept at all is `RUN_EVENT_RECORDING`.
 */
export function observeRun(recorder: ObservationRecorder, ref: AgentRunRef, frozen: AgentRunView["frozen"], start: RunObservationStart, model: PrologueModelConfiguration | undefined): RoundObserver {
  const work = { run_id: ref.run_id }, subjects = [{ kind: "agent_session", id: ref.session_id }];
  const conditions = {
    prompts: frozen.prompts.map(prompt => ({ key: prompt.prompt_id, hash: prompt.user_revision === undefined ? prompt.hash : `${prompt.hash}+${prompt.user_revision}` })),
    skills: frozen.skills.map(skillSubject),
    model: { provider: model?.protocol ?? "unknown", model_id: frozen.model_id },
  };
  // The recorder only queues, but a fault in it must never reach the round it describes.
  const put: PutFact = (input) => { try { recorder.record(input); } catch { /* counted by nobody: the round goes on unrecorded */ } };
  const record: RecordFact = (fact, outcome, more = {}) => put({ fact, outcome, work, subjects, ...more });
  const ctx: RunObservationContext = { ref, frozen, work, subjects, conditions, put, record, sentTo: new Map(), receipts: new Set() };
  recordRunStartFacts(ctx, start);
  const on = createRunEventHandlers(ctx);
  // The adapter's event type ends in an open shape for frames its own projection does not read; a kind is handled here exactly when the table says it is recorded.
  const event = (item: PrologueEvent) => { if (Object.hasOwn(on, item.type)) (on[item.type as RecordedRunEvent] as (item: PrologueEvent) => void)(item); };
  // What was sent, byte for byte as text; a request that never left keeps no body (nothing reached the model).
  // A subagent's request is its own run's work, in its own session, naming the run that dispatched it.
  const request = (sent: ModelRequestObserved, parent?: string) => recordModelRequest(ctx, sent, parent);
  return { event, request };
}
