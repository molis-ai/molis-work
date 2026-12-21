import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentQuestion, AgentQuestionProblem, InteractionRequestResult } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { agentQuestionView, questionErrors } from "./agent-question-card.js";
import { readText } from "@molis-ai/molis-work-host-base";

const isQuestion = (value: unknown): value is AgentQuestion => isRecord(value) && Number.isInteger(value.index) && typeof value.prompt === "string" && Array.isArray(value.options);
const isProblem = (value: unknown): value is AgentQuestionProblem => isRecord(value) && Number.isInteger(value.question) && typeof value.reason === "string";

/** A plugin answer that asks the person first (contracts `InteractionRequestResult`), whichever plugin gave it. */
function isInteractionRequest(body: Record<string, unknown>): body is Record<string, unknown> & InteractionRequestResult {
  const interaction = body.interaction;
  return body.status === "needs_input" && isRecord(interaction) && typeof interaction.interaction_id === "string" && typeof interaction.why === "string"
    && Array.isArray(interaction.questions) && interaction.questions.length > 0 && interaction.questions.every(isQuestion);
}

/**
 * What the Host adds to a plugin route's answer on its way to the page, for every plugin alike (specs/ai-interaction-experience
 * S1): a plugin action that asks the person first gets the shared question data the Assistant and Coding show, with the
 * plugin's own footer line; a refusal whose `details.problems` are question problems gets each field's line in the reader's
 * language, worded as the Assistant's card words them. Anything else passes through unchanged. The plugin decides what to ask
 * and checks the answer; the Host supplies localized labels.
 */
export function withPluginInteraction(body: unknown): unknown {
  if (!isRecord(body)) return body;
  if (isInteractionRequest(body)) {
    const { interaction } = body;
    const view = agentQuestionView({ pending_id: interaction.interaction_id, kind: "plugin-interaction", prompt: interaction.why, options: [], allows_free_text: false,
      questions: interaction.questions }, readText, {}, interaction.note ? interaction.note : uiText.text("workbench.plugin-interaction-answer.once-answer-goes"));
    return { ...body, interaction: { ...interaction, view } };
  }
  const details = body.details;
  if (!isRecord(details) || details.errors !== undefined || !Array.isArray(details.problems) || !details.problems.length || !details.problems.every(isProblem)) return body;
  // The questions refused, when the plugin sends them back, let each line name the limit it crossed.
  const asked = Array.isArray(details.questions) && details.questions.every(isQuestion) ? details.questions : [];
  return { ...body, details: { ...details, errors: questionErrors(details.problems, readText, asked) } };
}
