import { randomUUID } from "node:crypto";
import { ActionError, bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { arraySchema, createInFlightCoalescer, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { goalActor } from "./action-contract.js";
import { goalEntryActions, type GoalSplitInput } from "./contract/goal-entry-actions.js";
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
type Receipt = { proposal_id: string; observed_event_cursor: number } | { json_invalid: true; text: string };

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

type GeneratedSteps = { json_invalid: true; text: string } | { titles: string[] };

export function splitStepsHandler(model: PluginModelClient | undefined, window: GoalsProjectWindow, projectId: string, journal: GoalsJournal,
  submit: GoalTreeApplicationApi["submitGoalTreeProposal"], readProposal: (id: string) => Submitted["proposal"]) {
  const coalescer = createInFlightCoalescer<GeneratedSteps>();
  return bindActionHandler(action, async (input, caller) => {
    const actorId = goalActor(caller).actor_id, key = input.idempotency_key, hash = requestHash(input);
    const replay = () => {
      const record = journal.getIdempotency(projectId, actorId, action.capability_id, key);
      if (!record) return;
      if (record.request_hash !== hash) throw new ActionError("goals.request.idempotency_key_reused", t.text("goals.split.request-changed"));
      const receipt = record.outcome as Receipt;
      return "json_invalid" in receipt ? receipt : { proposal: readProposal(receipt.proposal_id), observed_event_cursor: receipt.observed_event_cursor, replayed: true };
    };
    const saved = window.read(replay);
    if (saved) return saved;
    const request = JSON.stringify([actorId, key, hash]);
    const runModel = async (signal: AbortSignal): Promise<GeneratedSteps> => {
      if (!model) throw new ActionError("actions.connection_required", t.text("goals.split.model-required"));
      const passages = input.fragment.targets.map(target => target.text);
      const reply = await model.complete({ prompt_id: "goals.fragment.split", data: fencedMaterials(passages, randomUUID()) }, { output, signal });
      reply.validateResult();
      return reply.json_invalid
        ? { json_invalid: true as const, text: reply.text }
        : { titles: (reply.value as Steps).steps.map(step => step.title) };
    };
    let generated: GeneratedSteps;
    for (;;) {
      let led = false;
      try {
        generated = await coalescer.run(
          request,
          signal => {
            led = true;
            return runModel(signal);
          },
          {
            signal: caller.signal,
            assertCurrent: () => {
              caller.signal?.throwIfAborted();
              caller.assert_authority_current?.();
            },
            beforeReturn: () => caller.beforeEffect(),
          },
        );
        break;
      } catch (error) {
        // Plugin model calls are bound to the starting call's action scope (C-09): if a peer leader was aborted or
        // revoked while this caller is still live and authorized, promote this caller to run under its own authority.
        if (led || caller.signal?.aborted) throw error;
        caller.assert_authority_current?.();
        await caller.beforeEffect();
        const peerEnded = (error instanceof Error && error.name === "AbortError")
          || (error instanceof ActionError && (
            error.code === "actions.cancelled"
            || error.code === "actions.forbidden"
            || error.code === "actions.plugin_permission"
            || error.code === "actions.provider_stopped"
            || error.code === "plugin.model_action_required"
          ));
        if (!peerEnded) throw error;
      }
    }
    const already = window.read(replay);
    if (already) return already;
    return window.write(caller, () => {
      const raced = replay();
      if (raced) return raced;
      const result = "json_invalid" in generated ? generated
        : submit({ ...stepProposal(input, generated.titles), project_id: projectId, actor_id: actorId,
          submitted_session_id: caller.runtime_session_id, idempotency_key: randomUUID() });
      const receipt: Receipt = "proposal" in result ? { proposal_id: result.proposal.proposal_id, observed_event_cursor: result.observed_event_cursor } : result;
      journal.putIdempotency({ projectId, actorId, operation: action.capability_id, key, requestHash: hash, outcome: receipt, at: new Date().toISOString() });
      return result;
    });
  });
}
