/**
 * What a link hands on to the next station, fixed and saved before anything reaches it: the judgment rule a link can use, the rule run on the
 * step's content, and the handoff made by rule, template, model or the person. `createWorkflowsActionHandlers` binds `prepareHandoff` to
 * `workflows.instances.continue`; nothing here keeps state.
 */
import { ActionError, type ActionExecutionContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { aiHandoffPrompt, applyFunctionRule, handoffKey, holdInstance, linkRefusal,
  type WorkflowHandoff, type WorkflowInstance, type WorkflowLink, type WorkflowPayload, type WorkflowVerdict } from "./model.js";
import { BRIEF_PRESET, usesBriefPreset } from "./template-fields.js";
import type { ContinueInput } from "./action-schema.js";
import type { WorkflowContentPorts, WorkflowsActionPorts } from "./actions.js";
import { handoffFlags, withPending } from "./continuation.js";
import { refusalReason, workflowsErrors } from "./error.js";
import type { WorkflowsStore } from "./store.js";
import { readStep, resolveStation, type Pending, type Reach, type RunScope } from "./step-runner.js";

const AI_HANDOFF_OUTPUT = {
  name: "workflow_handoff",
  schema: {
    type: "object",
    properties: { title: { type: "string" }, body: { type: "string", minLength: 1, pattern: "\\S" } },
    required: ["title", "body"],
    additionalProperties: false,
  },
};

/** What preparing a handoff needs besides the write: whether the text model is usable, and the model call itself. */
export interface HandoffScope extends RunScope {
  readonly ports: Pick<WorkflowsActionPorts, "textModel" | "complete">;
}

/** A published Choice rule a link can use to decide whether content goes on. */
export interface WorkflowJudgmentChoice {
  readonly ref: { readonly capability_id: string; readonly provider_id: string };
  readonly title: string;
  readonly description: string;
  readonly choices: readonly string[];
  readonly available: boolean;
  readonly reason?: string;
}

/** Choice rules come from the caller's directory: a published judgment whose result names a finite set of answers. */
export function workflowJudgmentChoices(directory: readonly ActionView[]): WorkflowJudgmentChoice[] {
  return directory.flatMap(view => {
    if (view.action.kind !== "judgment" || view.operation !== "command" || !view.action.audiences.includes("workflow")) return [];
    const data = (view.action.output_schema?.properties as Record<string, { properties?: Record<string, { enum?: unknown[] }> }> | undefined)?.data;
    const choices = data?.properties?.choice?.enum?.filter((value): value is string => typeof value === "string") ?? [];
    if (!choices.length) return [];
    return [{ ref: { capability_id: view.capability_id, provider_id: view.provider.provider_id }, title: view.action.title,
      description: view.action.description, choices, available: view.availability.available,
      ...(view.availability.available ? {} : { reason: refusalReason(view.availability, "workflows.ready.rule-unavailable") }) }];
  });
}

/** Runs the link's exact rule on the step's content, with the caller's own authority; a changed or revoked rule stops here. */
async function judge(reach: Reach, link: WorkflowLink, handed: WorkflowPayload): Promise<WorkflowVerdict> {
  const ref = link.judgment!;
  const view = await reach.find(ref);
  if (!view) throw workflowsErrors.not_ready("Saved judgment rule not found", { key: "workflows.ready.rule-gone" });
  if (!view.availability.available) throw workflowsErrors.not_ready("Judgment rule is unavailable", { key: "workflows.ready.rule-unavailable" });
  const content = [handed.title, handed.body].filter(Boolean).join("\n\n");
  const result = await reach.invoke({ capability_id: ref.capability_id, provider_id: ref.provider_id }, { content }) as
    { status: "ok" | "needs_review"; function_key: string; data: { choice?: string | null }; confidence: number | null };
  const choice = result.data?.choice ?? null;
  return { choice, status: result.status, passed: result.status === "ok" && !!choice && (link.pass ?? []).includes(choice),
    function_key: result.function_key, confidence: result.confidence ?? null };
}

/** What preparing a handoff left: one to deliver, a run a judgment stopped, or a run whose step another call handed on first (`kept`). */
export type PreparedHandoff = { stopped: WorkflowInstance } | { kept: WorkflowInstance; pending: Pending } | { instance: WorkflowInstance; pending: Pending };

/**
 * What this link hands on — by rule, template, model or the person — fixed and saved before anything reaches the next
 * station. A judgment that holds the content back stops the run instead.
 */
export async function prepareHandoff(scope: HandoffScope, caller: ActionExecutionContext, content: WorkflowContentPorts, reach: Reach, current: WorkflowInstance, from: number,
  input: ContinueInput): Promise<PreparedHandoff> {
  const resolved = { ...current.chain, stations: await Promise.all(current.chain.stations.map((station, index) => index < from ? station : resolveStation(reach, content, station))) };
  const link = current.chain.links[from]!;
  const refusal = linkRefusal(link, scope.ports.textModel());
  if (refusal) throw refusal;
  const handed = await readStep(content, current, from);
  let output: WorkflowPayload, actor: WorkflowHandoff["actor"], rule: WorkflowHandoff["rule"], judged: WorkflowVerdict | undefined;
  let answer: PluginModelResult | undefined;
  if (link.kind === "manual") {
    const edited = { title: (input.title ?? "").trim(), body: (input.body ?? "").trim() };
    if (!edited.title || !edited.body) throw workflowsErrors.invalid("Manual handoff needs a title and body", { key: "workflows.error.handoff-incomplete" });
    const unchanged = edited.title === handed.title.trim() && edited.body === handed.body.trim();
    // Edited content is no longer the object it was read from; unchanged, the receiver may still take that object itself.
    const { source_ref, ...rest } = handed;
    output = { ...rest, ...edited, ...(unchanged && source_ref ? { source_ref } : {}) };
    actor = "person";
  } else if (link.kind === "judgment") {
    // The rule only decides whether this content goes on; what goes on is the step's own content.
    const verdict = await judge(reach, link, handed);
    if (!verdict.passed) {
      const at = new Date().toISOString();
      const reason = verdict.status === "needs_review" ? "判断需要人确认，这一次没有交过去" : `判断结果是「${verdict.choice ?? "无"}」，不在可以交过去的结果里`;
      return { stopped: await scope.commit(caller, store => store.saveInstance(current, holdInstance(current, from, { at, reason, verdict }))) };
    }
    output = handed; actor = "judgment"; judged = verdict;
    rule = link.judgment!.title ?? link.judgment!.capability_id;
  } else if (link.kind === "function") {
    output = applyFunctionRule(link, handed);
    actor = "function";
    rule = { title_template: link.title_template, body_template: link.body_template };
  } else {
    if (!scope.ports.complete) throw new ActionError("actions.model_required", "No text model for AI handoff", { text_key: "common.error.model-required" });
    const prompt = aiHandoffPrompt(link, handed, current.chain.stations[from]!.plugin, current.chain.stations[from + 1]!.plugin);
    caller.signal?.throwIfAborted();
    answer = await scope.ports.complete(prompt, { output: AI_HANDOFF_OUTPUT, signal: caller.signal, beforeDispatch: caller.beforeEffect });
    // Keep a paid reply outside the schema whole so the person can read it in the handoff.
    const reply = answer.json_invalid ? { title: "", body: answer.text } : answer.value as Pick<WorkflowPayload, "title" | "body">;
    output = { title: reply.title.trim() || handed.title, body: reply.body, url: handed.url ?? null, source: handed.source ?? null };
    actor = "ai";
    rule = usesBriefPreset(link) ? { preset: BRIEF_PRESET } : link.instructions;
  }
  if (!output.body.trim()) throw workflowsErrors.invalid("Handoff produced an empty body", { key: "workflows.error.handoff-empty" });
  const pending: Pending = { key: handoffKey(current, from), kind: link.kind, actor, at: new Date().toISOString(), input: handed, output,
    ...(rule ? { rule } : {}), ...(judged ? { verdict: judged } : {}), ...(answer ? handoffFlags(answer) : {}) };
  const written = await scope.commit(caller, store => {
    // A cancelled, revoked or rebound call writes nothing (C-09): `commit` and the model's own check refuse it here.
    answer?.validateResult();
    if (pending.actor !== "ai") return { instance: store.saveInstance(current, { ...withPending(current, from, pending), chain: resolved }) };
    return keepModelHandoff(store, current, from, pending, resolved);
  });
  // Losing a race delivers nothing: the other call's fixed handoff wins, and this answer stays on the step.
  return { ...written, pending };
}

/**
 * Saves the model's handoff over the run as it is now (decision 70: an answer that came back is not dropped). While the step still
 * waits for a handoff it becomes the fixed one, whatever else moved; when another call fixed one meanwhile, or the run moved on, it is
 * kept on the step (`kept_handoffs`) and not handed on. A run that is gone leaves nothing to write to.
 */
function keepModelHandoff(store: WorkflowsStore, current: WorkflowInstance, from: number, pending: Pending, chain: WorkflowInstance["chain"]):
  { instance: WorkflowInstance } | { kept: WorkflowInstance } {
  const latest = store.instance(current.instance_id);
  const step = latest.steps[from];
  if (latest.status === "active" && latest.current === from && step && !step.pending && !step.handoff) {
    return { instance: store.saveInstance(latest, { ...withPending(latest, from, pending), chain }) };
  }
  if (!step) throw workflowsErrors.not_found("Workflow step no longer exists", { key: "workflows.error.step-not-found" });
  const { key: _key, ...answer } = pending;
  return { kept: store.saveInstance(latest, { ...latest, updated_at: new Date().toISOString(),
    steps: latest.steps.map((item, index) => index === from ? { ...item, kept_handoffs: [...(item.kept_handoffs ?? []), answer] } : item) }) };
}
