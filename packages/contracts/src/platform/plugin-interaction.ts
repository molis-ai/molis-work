import type { InteractionOperationView, InteractionQuestionView, InteractionStepRow } from "./ui-interaction.js";
import type { AgentPendingQuestion } from "../services/agent-interaction.js";
import type { AssistantCard } from "../services/assistant-cards.js";

/** A step a plugin adds after what waits on the person: `id` is what its own page reads back, `label` and `source` in its own words. */
export interface PluginInteractionStep {
  readonly id: string;
  readonly label: string;
  readonly source: string;
}

/** What the next-step row is drawn from: a round's records, as the plugin keeps them, and the plugin's own steps after them. */
export interface PluginInteractionNextSteps {
  readonly questions: readonly AgentPendingQuestion[];
  readonly cards: readonly AssistantCard[];
  /**
   * The round is over: the row also offers the result of its card that ran last, as a step pressing that result's 「打开」 by the
   * selector `[data-card="<card_id>"] [data-ix-press="open"]` (the page keeps each card in an element carrying `data-card`).
   */
  readonly finished?: boolean;
  readonly follow_ups?: readonly PluginInteractionStep[];
}

/**
 * Prepare localized, serializable controls from the supplied values. No record reads or writes and no grant.
 * The browser draws them with the public SDK. One brokered client serves every activation (S-56).
 */
export interface PluginInteractionClient {
  /** `reask`: a question that can no longer be answered offers 「请 AI 重新问」. */
  question(question: AgentPendingQuestion, options?: { readonly reask?: boolean }): Promise<InteractionQuestionView>;
  /** `redo`: a stale card offers a fresh preparation; only a keeper that can make one passes it. */
  card(card: AssistantCard, options?: { readonly redo?: boolean }): Promise<InteractionOperationView>;
  /** The label and ordered steps, including an empty list when there are none. */
  nextSteps(input: PluginInteractionNextSteps): Promise<InteractionStepRow>;
}
