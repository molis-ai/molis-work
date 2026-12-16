import { skillRefKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import type { AgentRoundSkill, AgentRunRef, AgentRunView, AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ObservationDetail, ObservationEvidenceInput, ObservationSubject, ObservationFactInput, ObservationOutcome, ObservationRecorder } from "@molis-ai/molis-work-contracts/services/observation";
import { actionToolRefs } from "./prologue-action-tools.js";
import type { ModelRequestObserved } from "@prologue/sdk";
import type { PrologueModelConfiguration } from "./prologue-ports.js";
import type { PrologueEvent } from "./prologue-stream.js";
import type { PrologueUsageReceipt } from "../inference.js";

const text = (role: string, body: string, media_type = "text/plain"): ObservationEvidenceInput => ({ role, ref: { kind: "content", media_type, text: body } });
const kept = (role: string): ObservationEvidenceInput => ({ role, ref: { kind: "missing", reason: "by_rule" } });
const count = (value: { source: string; tokens: number | undefined }) => value.source === "unknown" || value.tokens === undefined ? undefined : value.tokens;

function usageDetail(receipt: PrologueUsageReceipt): ObservationDetail {
  const detail: Record<string, number | string> = {};
  for (const [key, value] of [["input_tokens", receipt.input], ["output_tokens", receipt.output], ["cache_read_tokens", receipt.cacheRead], ["cache_write_tokens", receipt.cacheWrite]] as const) {
    const tokens = count(value);
    if (tokens !== undefined) detail[key] = tokens;
  }
  if (receipt.cost.source !== "unknown" && receipt.cost.amount !== undefined && receipt.cost.currency) { detail.cost = receipt.cost.amount; detail.currency = receipt.cost.currency; }
  return detail;
}

/**
 * What one Agent round did, as work records (specs/observation-collection/contract-design.md §4, design §4「各类 AI」): the start with the
 * versions in force and the task, the prompt and Skill bodies it was sent, messages the person added while it ran, each model reply (its text and any reasoning the model
 * reported, folded per model call), the tools it used, usage with its model, compaction, memory recall, guardrails, waits and the end.
 * An action tool's input and result are the action exit's record of the same call; here it is only linked, never stored twice. Each
 * request the round's loop sent is kept as the runtime handed it to the Host (`request`): what the model actually received, joined to
 * its usage by the model call's id. A compaction summary's request and an image a reply returned are not among them (by rule).
 */
/** What the round was sent at its start, as the Host froze it: the task, each prompt body, each Skill's body and each text material. */
export interface RunObservationStart {
  readonly task: string;
  readonly prompts: readonly { readonly prompt_id: string; readonly body: string }[];
  readonly skills: readonly AgentRoundSkill[];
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

const REQUEST_OUTCOME: Readonly<Record<ModelRequestObserved["status"], ObservationOutcome>> = { "response-observed": "succeeded", "dispatched-or-unknown": "unknown", "not-dispatched": "no_action" };
const SUBAGENT_END: Readonly<Record<string, ObservationOutcome>> = { completed: "succeeded", failed: "failed", cancelled: "cancelled" };

export function observeRun(recorder: ObservationRecorder, ref: AgentRunRef, frozen: AgentRunView["frozen"], start: RunObservationStart, model: PrologueModelConfiguration | undefined): RoundObserver {
  const work = { run_id: ref.run_id }, subjects = [{ kind: "agent_session", id: ref.session_id }];
  const conditions = {
    prompts: frozen.prompts.map(prompt => ({ key: prompt.prompt_id, version: prompt.user_revision === undefined ? prompt.hash : `${prompt.hash}+${prompt.user_revision}` })),
    skills: frozen.skills.map(skillSubject),
    model: { provider: model?.protocol ?? "unknown", model_id: frozen.model_id },
  };
  // The recorder only queues, but a fault in it must never reach the round it describes.
  const put = (input: ObservationFactInput) => { try { recorder.record(input); } catch { /* counted by nobody: the round goes on unrecorded */ } };
  const record = (fact: string, outcome: ObservationOutcome, more: Omit<ObservationFactInput, "fact" | "outcome" | "work" | "subjects"> = {}) => put({ fact, outcome, work, subjects, ...more });
  const tools = new Map<string, { name: string; input?: Record<string, unknown> }>();
  const actionTools = actionToolRefs(frozen.action_tools ?? []);
  let reply = "", reasoning = "";
  /** The model in force for the next usage: the round's own until a switch says otherwise. */
  let usageModel = conditions.model;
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
  if (materials.length) put({ fact: "agent.materials", outcome: "succeeded", work, subjects: [...subjects, ...sources], evidence: materials,
    detail: { text: start.materials.length, images: frozen.image_materials?.length ?? 0 } });
  for (const skill of start.skills) put({ fact: "agent.skill", outcome: "succeeded", stage: "effective", work,
    subjects: [...subjects, { kind: "skill", ...skillSubject(skill) }], detail: { origin: skill.origin, named: skill.named }, evidence: [text("body", skill.body)] });
  // What was sent, byte for byte as text; a request that never left keeps no body (nothing reached the model).
  // A subagent's request is its own run's work, in its own session, naming the run that dispatched it.
  const request = (sent: ModelRequestObserved, parent?: string) => put({ fact: "agent.model_request", outcome: REQUEST_OUTCOME[sent.status], stage: sent.status,
    ...(sent.runId === ref.run_id ? { work, subjects } : { work: { run_id: sent.runId }, subjects: [{ kind: "agent_session", id: sent.sessionId }] }),
    conditions: { model: { provider: sent.protocol ?? conditions.model.provider, model_id: sent.model ?? frozen.model_id } },
    detail: { model_call_id: sent.callId, bytes: sent.body.byteLength, attachments: sent.attachments, ...(parent === undefined ? {} : { parent_run_id: parent }) },
    evidence: [sent.status === "not-dispatched" ? kept("request") : text("request", new TextDecoder().decode(sent.body), "application/json")] });
  const event = (event: PrologueEvent) => {
    // The union ends in an open shape for frames this projection does not read, so fields are read by name as the stream defines them.
    const e: Record<string, unknown> = event;
    switch (event.type) {
      case "text-delta": reply += String(e.text ?? ""); return;
      case "reasoning-delta": reasoning += String(e.text ?? ""); return;
      case "prompt": flushReply(); record("agent.prompt", "succeeded", { stage: String(e.role), evidence: [text(e.role === "system" ? "system_prompt" : "message", String(e.text ?? ""))],
        ...(e.source ? { detail: { source: String(e.source) } } : {}) }); return;
      case "tool-call": { flushReply(); const call = e.call as { id: string; name: string; input?: Record<string, unknown> }; tools.set(call.id, call); return; }
      case "tool-result": {
        // An action tool is recorded by the provider and capability the Host bound to its name, so concurrent and repeated calls of
        // same-named capabilities stay apart (63-1 joins them to the action exit); its input and result are kept there, not here.
        const call = tools.get(String(e.callId)), name = String(e.name), action = actionTools.get(name);
        tools.delete(String(e.callId));
        record("agent.tool", e.outcome === "failed" ? "failed" : "succeeded", { stage: name, detail: { tool_call_id: String(e.callId), ...(e.errorCode ? { code: String(e.errorCode) } : {}),
          ...(action ? { provider_id: action.provider_id, capability_id: action.capability_id } : {}) },
          evidence: action ? [kept("input"), kept("result")] : [text("input", JSON.stringify(call?.input ?? {}), "application/json"), text("result", String(e.text ?? ""))] });
        return;
      }
      case "usage-recorded": case "compaction-usage-recorded": flushReply();
        // The round's model follows a switch; the compactor is frozen to the model the round started with (prologue-run.ts / prologue-compaction.ts).
        const usageConditions = { model: event.type === "usage-recorded" ? usageModel : conditions.model };
        record("agent.usage", "succeeded", { stage: event.type === "usage-recorded" ? "model" : "compaction", conditions: usageConditions,
          detail: { ...usageDetail(e.receipt as PrologueUsageReceipt), ...(event.type === "usage-recorded" && e.callId ? { model_call_id: String(e.callId) } : {}) } }); return;
      case "compacted": record("agent.compaction", "succeeded", { detail: e.replaced === undefined ? {} : { replaced: Number(e.replaced) } }); return;
      case "compaction-failed": record("agent.compaction", "failed", { detail: e.why ? { why: String(e.why) } : {} }); return;
      case "compaction-cancelled": record("agent.compaction", "cancelled"); return;
      case "compaction-skipped": record("agent.compaction", "no_action"); return;
      case "memory-recalled": {
        const injected = (e.injected ?? []) as ReadonlyArray<{ id: string; version: number }>, retrieval = e.retrieval as { outcome: string } | undefined;
        put({ fact: "agent.memory", outcome: retrieval && retrieval.outcome !== "ready" && retrieval.outcome !== "none" ? retrieval.outcome === "cancelled" ? "cancelled" : "failed" : "succeeded",
          stage: "recalled", work, subjects: [...subjects, ...injected.map(item => ({ kind: "memory", id: item.id, version: item.version }))],
          detail: { injected: injected.length, omitted: ((e.omitted ?? []) as unknown[]).length, unavailable: ((e.unavailable ?? []) as unknown[]).length, ...(retrieval ? { retrieval: retrieval.outcome } : {}) } });
        return;
      }
      case "tripped":
        record("agent.guard", e.railFailed ? "failed" : "refused", { stage: String(e.stage), detail: { rail: String(e.rail), why: String(e.why) } });
        end("cancelled", { reason: event.type }); return;
      // Repeating itself no longer ends a round: the runtime gives the model one neutral reminder and goes on.
      case "repeat-noticed":
        record("agent.guard", "succeeded", { stage: "repeat", detail: { kind: String(e.kind), count: Number(e.count), ...(e.tool ? { tool: String(e.tool) } : {}) } }); return;
      case "awaiting-approval": flushReply(); record("agent.waiting", "waiting", { stage: "approval", detail: { why: String(e.why) } }); return;
      case "awaiting-input": flushReply(); record("agent.waiting", "waiting", { stage: "input", detail: { kind: String(e.kind), why: String(e.why) } }); return;
      case "retry-waiting": record("agent.retry", "waiting", { detail: { reason: String(e.reason), attempt: Number(e.attempt), wait_ms: Number(e.waitMs) } }); return;
      case "model-switched": { const to = e.to as { protocol: string; model: string };
        usageModel = { provider: to.protocol, model_id: to.model };
        record("agent.model", "succeeded", { stage: "switched", conditions: { model: usageModel } }); return; }
      case "turn-changes": { const changes = (e.changes ?? []) as ReadonlyArray<{ path: string; digest: string; checkpointId: string }>;
        record("agent.changes", "succeeded", { detail: { files: changes.length },
          evidence: changes.map(change => ({ role: change.path, ref: { kind: "owner", owner: "agent-runtime", id: change.checkpointId, version: change.digest } })) }); return; }
      // A subagent this round dispatched: when it started and how it ended, naming its run and session (its requests carry the same run).
      case "subagent-started": case "subagent-ended": { const child = { session: (e.session as { id: string }).id, run: (e.run as { id: string }).id };
        put({ fact: "agent.subagent", outcome: event.type === "subagent-started" ? "succeeded" : SUBAGENT_END[String(e.state)] ?? "unknown", stage: event.type === "subagent-started" ? "started" : "ended",
          work, subjects: [...subjects, { kind: "agent_session", id: child.session }], detail: { child_run_id: child.run, ...(e.character ? { character: String(e.character) } : {}) } }); return; }
      case "completed": end("succeeded"); return;
      case "failed": { const error = e.error as { code: string } | undefined; end("failed", error ? { code: error.code } : {}); return; }
      case "cancelled": end("cancelled"); return;
      default: return;
    }
  };
  return { event, request };
}
