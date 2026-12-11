import { ActionError, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { bindActionHandler, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { parseCodingPlan } from "./plan-content.js";
import { savePlanProposal } from "./rounds.js";
import { tellSessionChanged } from "./session-notice.js";
import type { CodingSessionStore } from "./store.js";
import { codingErrorIn, codingFailure } from "./words.js";

const stepNumber = { type: "integer", minimum: 1 };
const step = {
  type: "object", additionalProperties: false, required: ["title", "acceptance"],
  properties: {
    title: { type: "string", maxLength: 1000 }, acceptance: { type: "string", maxLength: 1000 },
    after: { type: "array", items: stepNumber, uniqueItems: true }, parent: stepNumber,
    story_points: { type: "number", exclusiveMinimum: 0 }, estimate_reason: { type: "string", maxLength: 500 },
  },
};

export const codingPlanPropose = createActionDefinition("coding.plan.propose", "local_write", {
  title: "提交编码计划提案", title_text: { key: "coding.action.plan-propose.title" },
  description: "在当前规划轮次保存供用户查看的计划提案", description_text: { key: "coding.action.plan-propose.description" },
  audiences: ["agent"], permissions: ["storage:private"], subject_kinds: ["coding_session"], authorship: "session",
  input_schema: { type: "object", additionalProperties: false, required: ["title", "steps", "blockers"],
    properties: { title: { type: "string", maxLength: 200 },
      // The shared plan validator reports the existing localized reason for too few or too many steps.
      steps: { type: "array", items: step }, blockers: { type: "array", items: { type: "string", maxLength: 2000 } },
      change_reason: { type: "string", maxLength: 2000 } } },
  output_schema: { type: "object", properties: { proposed: { const: true } }, required: ["proposed"] },
});

/** A planning round can write its proposal and use the same queries it could use before. */
export function planningTools(provider: string, tools: ExactActionReference[], offered: readonly ActionView[], mcpTools: number,
  character: readonly ExactActionReference[] | null | undefined): ExactActionReference[] {
  const proposal = { capability_id: codingPlanPropose.capability_id, provider_id: provider };
  const own = (ref: ExactActionReference) => ref.capability_id === proposal.capability_id && ref.provider_id === provider;
  if (mcpTools || tools.some(tool => !own(tool) && !offered.some(view => view.capability_id === tool.capability_id
    && view.provider.provider_id === tool.provider_id && view.operation === "query"))) throw codingFailure("coding.server.plan-tools");
  if (tools.some(own) || (character && !character.some(own))
    || !offered.some(view => view.capability_id === proposal.capability_id && view.provider.provider_id === provider && view.availability.available)) return tools;
  return [...tools, proposal];
}

export function bindPlanProposal(context: PluginStartContext, sessions: CodingSessionStore) {
  return bindActionHandler(codingPlanPropose, async (input, call) => {
    // Only this plugin's Agent in its Host-authenticated session. No business argument can address a different round.
    const denied = () => new ActionError("actions.forbidden", codingFailure("coding.server.plan-caller").message);
    if (call.audience !== "agent" || call.principal.kind !== "plugin" || call.principal.plugin_uuid !== context.plugin_id
      || !context.project_id || context.project_id !== call.project_id || !call.runtime_session_id) throw denied();
    const record = sessions.byRuntimeSession(context.project_id, call.runtime_session_id);
    if (!record) throw denied();
    const { latest_run: run } = await context.services!.actions!.invoke(agent.readSession,
      [{ runtime_id: record.runtime_id, session_id: call.runtime_session_id }], { signal: call.signal, beforeEffect: call.beforeEffect, assert_authority_current: call.assert_authority_current });
    if (!run || run.ref.session_id !== call.runtime_session_id || isTerminalOrReconcilingAgentPhase(run.phase)
      || run.frozen.role_id !== "planner" || !call.call_id || run.frozen.call_id !== call.call_id
      || !run.frozen.action_tools?.some(ref => ref.capability_id === codingPlanPropose.capability_id && ref.provider_id === context.provider_id)) throw denied();
    let content;
    try { content = parseCodingPlan(input, "agent"); } catch (error) {
      const reason = codingErrorIn(error) as Error & { codingKey: string };
      throw new ActionError("actions.input_invalid", reason.message, { text_key: reason.codingKey });
    }
    await call.beforeEffect();
    call.signal?.throwIfAborted();
    context.requireGrant("storage:private");
    savePlanProposal(context.services!.storage!, run.ref, content);
    tellSessionChanged(context, record.session_id);
    return { proposed: true };
  });
}
