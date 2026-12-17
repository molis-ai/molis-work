import { ActionError, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalEventTrustedAuthoritySources, type GoalAcceptanceReading, type GoalEventTrustedAuthority } from "./contract/goals.js";
import { bindPreparedGoalAction, isDirectGoalHuman } from "./action-contract.js";
import { goalEntryActions } from "./contract/goal-actions.js";
import type { GoalEventApplication } from "./goal-event-application.js";

export const goalDecisionAction = goalEntryActions.decide;

function authority(caller: ActionCallContext): GoalEventTrustedAuthority {
  const provenance = caller.user_action;
  if (!isDirectGoalHuman(caller) || !caller.actor_id.trim()
    || !provenance?.conversation_ref.trim() || !provenance.message_ref.trim()) {
    throw new ActionError("goals.event_decision.untrusted_actor", "Decision lacks a verified user or action source", { text_key: "goals.error.decision-person-only" });
  }
  const source = goalEventTrustedAuthoritySources.find(value => value === provenance.source);
  if (!source) {
    throw new ActionError("goals.event_decision.runtime_dialogue_not_user", "A model conversation cannot authorize a decision", { text_key: "goals.error.decision-person-only" });
  }
  return { actor_id: caller.actor_id, actor_kind: "user", authority_source: source,
    conversation_ref: provenance.conversation_ref, message_ref: provenance.message_ref };
}

export function createGoalDecisionActionHandler(events: GoalEventApplication, projectId: string): ActionHandlerBinding {
  return { ...bindPreparedGoalAction(goalDecisionAction, (input, caller, acceptance?: GoalAcceptanceReading) =>
    events.recordTrustedDecision({ ...input, project_id: projectId, authority: authority(caller), acceptance })),
    availability(caller) {
      try { authority(caller); return { available: true }; }
      catch (error) { if (error instanceof ActionError) return { available: false, code: error.code, reason: error.message, text_key: error.text_key, text_args: error.text_args }; throw error; }
    },
  };
}
