import { ActionError, bindActionHandler, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { GoalTreeProposalDecisionAuthority } from "./contract/governance-collaboration.js";
import type { GoalTreeApplicationApi } from "./goal-tree-contract.js";
import { ATTENTION_WRITE_PERMISSION, goalActor, isDirectGoalHuman, usingServices } from "./action-contract.js";
import { goalEntryActions } from "./contract/goal-actions.js";

export const goalsTreeActions = {
  treeSubmit: usingServices(goalEntryActions.treeSubmit, [ATTENTION_WRITE_PERMISSION]),
  treeRead: goalEntryActions.treeRead,
  treeCheck: goalEntryActions.treeCheck,
  treeDecide: usingServices(goalEntryActions.treeDecide, [ATTENTION_WRITE_PERMISSION]),
} as const;

function authority(caller: ActionCallContext): GoalTreeProposalDecisionAuthority {
  const p = caller.user_action;
  if (!isDirectGoalHuman(caller) || !caller.actor_id.trim()
    || !p?.conversation_ref.trim() || !p.message_ref.trim() || (p.source !== "web" && p.source !== "management")) {
    throw new ActionError("goals.goal_tree_proposal.untrusted_actor", "Proposal approval lacks a verified user action", { text_key: "goals.error.decision-person-only" });
  }
  return { actor_id: caller.actor_id, actor_kind: "user", authority_source: p.source,
    conversation_ref: p.conversation_ref, message_ref: p.message_ref,
    whole_confirmation_prompted: p.whole_confirmation_prompted,
    prompted_proposal_id: p.prompted_subject_id };
}
export function createGoalsTreeActionHandlers(tree: GoalTreeApplicationApi, projectId: string): ActionHandlerBinding[] {
  return [
    bindActionHandler(goalsTreeActions.treeSubmit, (input, caller) => tree.submitGoalTreeProposal({
      ...input, project_id: projectId, actor_id: goalActor(caller).actor_id, submitted_session_id: caller.runtime_session_id })),
    bindActionHandler(goalsTreeActions.treeRead, input => tree.listGoalTreeProposals({ ...input, project_id: projectId })),
    bindActionHandler(goalsTreeActions.treeCheck, (input, caller) => tree.checkGoalTreeProposal({
      ...input, project_id: projectId, actor_id: goalActor(caller).actor_id })),
    bindActionHandler(goalsTreeActions.treeDecide, (input, caller) => tree.decideGoalTreeProposal({
      ...input, project_id: projectId, authority: authority(caller), runtime_actor_id: caller.audit_actor_id }), {
      availability(caller) {
        try { authority(caller); return { available: true }; }
        catch (error) { if (error instanceof ActionError) return { available: false, code: error.code, reason: error.message, text_key: error.text_key, text_args: error.text_args }; throw error; }
      },
    }),
  ];
}
