import { randomUUID } from "node:crypto";
import { ActionError, bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelClient, PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { arraySchema, createInFlightCoalescer, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { goalActor } from "./action-contract.js";
import { goalEntryActions, type GoalSplitInput, type GoalSplitInvalidReply } from "./contract/goal-entry-actions.js";
import type { GoalTreeProposalItemInput } from "./contract/governance-collaboration.js";
import { owningGoal } from "./fragment-offers.js";
import type { GoalTreeApplicationApi } from "./goal-tree-contract.js";
import type { GoalsJournal } from "./module/repository.js";
import { requestHash } from "./module/command-support.js";
import type { GoalsProjectWindow } from "./plugin-acceptance.js";

const action = goalEntryActions.fragmentSplit;

// R8 product preset (A4 #27): a split proposes at least one step, each with a nonblank title.
const stepSchema = { ...objectSchema({ title: { type: "string", pattern: "\\S" } }), additionalProperties: false };
const output = { name: "goal_steps", schema: { ...objectSchema({ steps: { ...arraySchema(stepSchema), minItems: 1 } }), additionalProperties: false } };
type Steps = { steps: { title: string }[] };
type Submitted = ReturnType<GoalTreeApplicationApi["submitGoalTreeProposal"]>;
type Receipt = { proposal_id: string; observed_event_cursor: number } | GoalSplitInvalidReply;

function stepProposal(input: GoalSplitInput, titles: string[]) {
  const { fragment, summary } = input;
  const root = owningGoal(fragment);
  const source = fragment.object.title || t.text("goals.split.selection");
  const source_refs = [`${fragment.object.kind}:${fragment.object.id}`];
  const reason = t.text("goals.split.from", { source });
  const problem = t.text("goals.split.problem");
  const expected_effect = t.text("goals.split.effect");
  const non_goals = [t.text("goals.split.keep-source")];
  // R8 product preset (A4 #27, 2026-12-10): retain the existing proposal confidence as metadata awaiting human confirmation.
  const provenance = { source_refs, confidence: 0.6, reason };
  const items: GoalTreeProposalItemInput[] = [];
  for (const title of titles) {
    const goalId = randomUUID(), itemId = randomUUID();
    const explanation = { problem, expected_effect: title, non_goals, depends_on_item_ids: [] };
    items.push({ ...provenance, kind: "goal", operation: "create", item_id: itemId, payload: { goal_id: goalId, title, why: reason }, explanation });
    if (root) items.push({ ...provenance, kind: "relation", operation: "create",
      payload: { from_goal_id: goalId, to_goal_id: root.id, type: "part_of", reason },
      explanation: { ...explanation, depends_on_item_ids: [itemId] } });
  }
  return { summary, root_goal_id: root?.id, items, narrative: { why_now: reason, problem, expected_effect, main_path: titles, non_goals } };
}

// The caller ended, not the request: a live waiter of the same request carries on under its own authority.
function interruption(error: unknown): error is Error {
  return (error instanceof Error && error.name === "AbortError")
    || (error instanceof ActionError && (
      error.code === "actions.cancelled"
      || error.code === "actions.forbidden"
      || error.code === "actions.plugin_permission"
      || error.code === "actions.provider_stopped"
      || error.code === "plugin.model_action_required"
    ));
}

function interruptedCall(error: unknown) {
  if (interruption(error)) return { interrupted: error };
  throw error;
}

export function splitStepsHandler(model: PluginModelClient | undefined, window: GoalsProjectWindow, projectId: string, journal: GoalsJournal,
  submit: GoalTreeApplicationApi["submitGoalTreeProposal"], readProposal: (id: string) => Submitted["proposal"]) {
  const coalescer = createInFlightCoalescer<Submitted | GoalSplitInvalidReply | { interrupted: Error }>();
  // A paid answer is not thrown away (decision 70). When the caller that asked ends before the answer is saved, the answer is kept
  // in this activation; the next live caller of the same request saves it once the platform has rechecked it, and nothing is asked again.
  const held = new Map<string, PluginModelResult>();
  return bindActionHandler(action, async (input, caller) => {
    const actorId = goalActor(caller).actor_id, key = input.idempotency_key, hash = requestHash(input);
    const replay = () => {
      const record = journal.getIdempotency(projectId, actorId, action.capability_id, key);
      if (!record) return;
      if (record.request_hash !== hash) throw new ActionError("goals.request.idempotency_key_reused", "Split request key reused with different input", { text_key: "goals.split.request-changed" });
      const receipt = record.outcome as Receipt;
      return "json_invalid" in receipt ? receipt : { proposal: readProposal(receipt.proposal_id), observed_event_cursor: receipt.observed_event_cursor, replayed: true };
    };
    const request = JSON.stringify([actorId, key, hash]);
    // The call that asked validates its own answer; a kept answer was rechecked instead. Share the committed result with waiters.
    const commit = (reply: PluginModelResult, asked: boolean) => window.write(caller, () => {
      if (asked) reply.validateResult();
      const raced = replay();
      if (raced) return raced;
      const result = reply.json_invalid
        ? { json_invalid: true as const, text: reply.text, ...(reply.truncated ? { truncated: reply.truncated } : {}) }
        : submit({ ...stepProposal(input, (reply.value as Steps).steps.map(step => step.title)), project_id: projectId, actor_id: actorId,
          submitted_session_id: caller.runtime_session_id, idempotency_key: randomUUID() });
      const receipt: Receipt = "proposal" in result ? { proposal_id: result.proposal.proposal_id, observed_event_cursor: result.observed_event_cursor } : result;
      journal.putIdempotency({ projectId, actorId, operation: action.capability_id, key, requestHash: hash, outcome: receipt, at: new Date().toISOString() });
      return result;
    });
    const generateAndSubmit = async (signal: AbortSignal) => {
      let reply = held.get(request);
      const asked = !reply;
      if (reply) {
        held.delete(request);
        try { await reply.retry!.recheck(); }
        catch (error) {
          if (interruption(error)) held.set(request, reply); else reply.retry!.release();
          return interruptedCall(error);
        }
      } else {
        if (!model) throw new ActionError("actions.model_required", "Splitting goal steps requires a text model", { text_key: "common.error.model-required" });
        const passages = input.fragment.targets.map(target => target.text);
        const answer = await model.complete({ prompt_id: "goals.fragment.split", data: "", materials: { source: "selection", passages } },
          { output, signal, retain_for_retry: true }).catch(interruptedCall);
        if ("interrupted" in answer) return answer;
        reply = answer;
      }
      try {
        const result = await commit(reply, asked);
        reply.retry?.release();
        return result;
      } catch (error) {
        if (!reply.retry || !interruption(error)) { reply.retry?.release(); throw error; }
        held.set(request, reply);
        return { interrupted: error };
      }
    };
    for (;;) {
      // Another waiter may have committed while this caller rechecked its authority to take over.
      const saved = window.read(replay);
      if (saved) return saved;
      let led = false;
      const result = await coalescer.run(request, signal => {
        led = true;
        return generateAndSubmit(signal);
      }, {
        signal: caller.signal,
        assertCurrent: () => caller.assert_authority_current?.(),
        beforeReturn: () => led ? undefined : caller.beforeEffect(),
      });
      if ("interrupted" in result) {
        if (led) throw result.interrupted;
        continue;
      }
      return !led && "proposal" in result ? { ...result, replayed: true } : result;
    }
  });
}
