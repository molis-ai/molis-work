import { skillRefKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import type { AgentRoundSkill, AgentRunRef, AgentRunView, AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ObservationDetail, ObservationEvidenceInput, ObservationSubject, ObservationFactInput, ObservationOutcome, ObservationRecorder } from "@molis-ai/molis-work-contracts/services/observation";
import { actionToolRefs } from "./prologue-action-tools.js";
import type { ModelEvent, ModelRequestObserved } from "@prologue/sdk";
import { GATEWAY_TOOLS } from "../gateway-prompts.js";
import { promptIncludesCache } from "../inference.js";
import type { PrologueModelConfiguration } from "./prologue-ports.js";
import { runtimeFailureClass, usageFactDetail, type RecordedRunEvent } from "./prologue-event-recording.js";
import type { PrologueEvent } from "./prologue-stream.js";

const text = (role: string, body: string, media_type = "text/plain"): ObservationEvidenceInput => ({ role, ref: { kind: "content", media_type, text: body } });
const kept = (role: string): ObservationEvidenceInput => ({ role, ref: { kind: "missing", reason: "by_rule" } });
/** The Assistant's fixed tools that call the action their input names; its other fixed tools look things up, offer or talk. */
const CALLING_TOOLS: ReadonlySet<string> = new Set([GATEWAY_TOOLS.read, GATEWAY_TOOLS.change, GATEWAY_TOOLS.direct]);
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

/**
 * What one Agent round did, as work records (specs/observation-collection/contract-design.md §4, design §4「各类 AI」): the start with the
 * versions in force and the task, the prompt and Skill bodies it was sent, messages the person added while it ran, each model reply (its text and any reasoning the model
 * reported, folded per model call), the tools it used, usage with its model, compaction, memory recall, guardrails, waits and the end.
 * An action tool's input and result are the action exit's record of the same call; here it is only linked, never stored twice: both carry
 * the round's run and the tool call's number. Each request the round's loop sent is kept as the runtime handed it to the Host (`request`):
 * what the model actually received, joined to its usage by the model call's id. A compaction summary's request and an image a reply returned
 * are not among them (by rule). Which events are kept at all is `RUN_EVENT_RECORDING`.
 */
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

type Handlers = { readonly [Type in RecordedRunEvent]: (event: ModelEvent & { readonly type: Type }) => void };

export function observeRun(recorder: ObservationRecorder, ref: AgentRunRef, frozen: AgentRunView["frozen"], start: RunObservationStart, model: PrologueModelConfiguration | undefined): RoundObserver {
  const work = { run_id: ref.run_id }, subjects = [{ kind: "agent_session", id: ref.session_id }];
  const conditions = {
    prompts: frozen.prompts.map(prompt => ({ key: prompt.prompt_id, hash: prompt.user_revision === undefined ? prompt.hash : `${prompt.hash}+${prompt.user_revision}` })),
    skills: frozen.skills.map(skillSubject),
    model: { provider: model?.protocol ?? "unknown", model_id: frozen.model_id },
  };
  // The recorder only queues, but a fault in it must never reach the round it describes.
  const put = (input: ObservationFactInput) => { try { recorder.record(input); } catch { /* counted by nobody: the round goes on unrecorded */ } };
  const record = (fact: string, outcome: ObservationOutcome, more: Omit<ObservationFactInput, "fact" | "outcome" | "work" | "subjects"> = {}) => put({ fact, outcome, work, subjects, ...more });
  const tools = new Map<string, { name: string; input?: Record<string, unknown> }>();
  const actionTools = actionToolRefs(frozen.action_tools ?? []);
  let reply = "", reasoning = "";
  /** The model each of the round's own requests went to, by its call number: the receipt of a call is never given to the model in use at the time. */
  const sentTo = new Map<string, { provider: string; model_id: string }>(), receipts = new Set<string>();
  const flushReply = () => {
    if (!reply && !reasoning) return;
    record("agent.reply", "succeeded", { evidence: [...(reply ? [text("reply", reply)] : []), ...(reasoning ? [text("reasoning", reasoning)] : [])] });
    reply = ""; reasoning = "";
  };
  const end = (outcome: ObservationOutcome, detail: ObservationDetail = {}) => { flushReply(); record("agent.run", outcome, { stage: "ended", detail }); };

  record("agent.run", "succeeded", { stage: "started", conditions: { ...conditions, tools: [...frozen.host_tools] }, evidence: [text("task", start.task)],
    detail: { role_id: frozen.role_id, execution: frozen.execution, ...(frozen.history ? { history: frozen.history } : {}) } });
  // The bodies in force are kept here because their owners keep only the current one (D1): what the model was told, not what it says now.
  if (start.prompts.length) record("agent.instructions", "succeeded", { conditions: { prompts: conditions.prompts }, evidence: start.prompts.map(prompt => text(`prompt:${prompt.prompt_id}`, prompt.body)) });
  // The materials the Host put into the round: the very text the model could read, and where each came from at the version read.
  const sources = start.materials.flatMap((item): ObservationSubject[] => item.material_ref ? [{ kind: item.material_ref.subject.kind, id: item.material_ref.subject.id,
    ...(item.read_revision !== undefined ? { version: item.read_revision } : {}) }] : item.source_version_uuid !== undefined ? [{ kind: "artifact", id: item.source_version_uuid }] : []);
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
    const named = { work, subjects: [...subjects, { kind: "skill", ...skillSubject(skill) }], detail: { origin: skill.origin, picked: skill.named ? "named" : "role" } };
    put({ fact: "agent.skill", outcome: "succeeded", stage: "selected", ...named });
    put({ fact: "agent.skill", outcome: "succeeded", stage: "effective", ...named, evidence: [text("body", skill.body)] });
  }
  // What was sent, byte for byte as text; a request that never left keeps no body (nothing reached the model).
  // A subagent's request is its own run's work, in its own session, naming the run that dispatched it.
  const request = (sent: ModelRequestObserved, parent?: string) => {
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
  };
  /** One receipt per call: the model is the one the receipt names, else the one the Host saw the call sent to, else unknown. */
  const usage = (stage: "model" | "compaction", event: ModelEvent & { readonly type: "usage-recorded" | "compaction-usage-recorded" }) => {
    flushReply();
    if (receipts.has(`${stage}:${event.callId}`)) return;
    receipts.add(`${stage}:${event.callId}`);
    const attempt = event.type === "usage-recorded" ? event.attempt : undefined, sent = sentTo.get(event.callId);
    const target = attempt ? { provider: attempt.protocol, model_id: attempt.model } : sent;
    const detail = usageFactDetail(event.receipt);
    record("agent.usage", !attempt || attempt.outcome === "completed" ? "succeeded" : attempt.outcome, { stage, ...(target ? { conditions: { model: target } } : {}),
      detail: { ...detail, ...(detail.prompt_includes_cache === undefined && target ? { prompt_includes_cache: promptIncludesCache(target.provider) } : {}), model_call_id: event.callId,
        ...(attempt ? { attempt: attempt.sequence, attempt_kind: attempt.kind, ...(attempt.reportedModel ? { reported_model: attempt.reportedModel } : {}) } : {}),
        ...(attempt?.outcome === "failed" ? { failure_code: attempt.failure.code, failure_class: runtimeFailureClass(attempt.failure.code, { status: attempt.failure.status }) } : {}),
        ...(event.type === "usage-recorded" && event.toolCallId ? { tool_call_id: event.toolCallId } : {}) } });
  };
  const waited = (stage: "settled" | "expired" | "cancelled", outcome: ObservationOutcome) => (event: ModelEvent & { readonly type: "pending-settled" | "pending-expired" | "pending-cancelled" }) =>
    record("agent.waiting", outcome, { stage, detail: { pending_id: event.pendingRef.id } });

  const on: Handlers = {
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
    "usage-recorded": event => usage("model", event),
    "compaction-usage-recorded": event => usage("compaction", event),
    "compaction-started": event => record("agent.compaction", "succeeded", { stage: "started", detail: event.preparation ? { preparation: event.preparation } : {} }),
    compacted: event => record("agent.compaction", "succeeded", { stage: "ended", detail: event.replaced === undefined ? {} : { replaced: event.replaced } }),
    "compaction-failed": event => record("agent.compaction", "failed", { stage: "ended", detail: failed(event.error?.code) }),
    "compaction-cancelled": () => record("agent.compaction", "cancelled", { stage: "ended" }),
    "compaction-skipped": () => record("agent.compaction", "no_action", { stage: "ended" }),
    "memory-recalled": event => {
      const injected = event.injected ?? [], retrieval = event.retrieval, cost = retrieval?.cost, recaller = cost?.recallerUsage;
      put({ fact: "agent.memory", outcome: retrieval && retrieval.outcome !== "ready" && retrieval.outcome !== "none" ? retrieval.outcome === "cancelled" ? "cancelled" : "failed" : "succeeded",
        stage: "recalled", work, subjects: [...subjects, ...injected.map(item => ({ kind: "memory", id: item.id, version: item.version }))],
        detail: { injected: injected.length, omitted: event.omitted?.length ?? 0, unavailable: event.unavailable?.length ?? 0, ...(retrieval ? { retrieval: retrieval.outcome } : {}),
          ...(retrieval?.errorCode ? failed(retrieval.errorCode) : {}), ...(retrieval?.attempts ? { retrieval_attempts: retrieval.attempts.length } : {}),
          ...(cost ? { recaller_calls: cost.recallerCalls, candidates: cost.candidatesExposed, cost_complete: cost.complete, ...(cost.elapsedMs === undefined ? {} : { elapsed_ms: cost.elapsedMs }) } : {}),
          ...(recaller?.inputTokens === undefined ? {} : { recaller_input_tokens: recaller.inputTokens }), ...(recaller?.outputTokens === undefined ? {} : { recaller_output_tokens: recaller.outputTokens }) },
        // Which way of looking was tried, how each ended and what it read: counts and codes, never a query or a memory's words.
        ...(retrieval?.attempts || cost ? { evidence: [text("retrieval", JSON.stringify({ attempts: retrieval?.attempts ?? [], cost: cost ?? null }), "application/json")] } : {}) });
    },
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
    "turn-changes": event => record("agent.changes", "succeeded", { detail: { files: event.changes.length },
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
  // The adapter's event type ends in an open shape for frames its own projection does not read; a kind is handled here exactly when the table says it is recorded.
  const event = (event: PrologueEvent) => { if (Object.hasOwn(on, event.type)) (on[event.type as RecordedRunEvent] as (event: PrologueEvent) => void)(event); };
  return { event, request };
}
