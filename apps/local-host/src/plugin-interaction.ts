import { t as uiText, textRefProblems } from "@molis-ai/molis-work-plugin-sdk/ui";
import { EFFECT_CLASSES, defineErrorCodes, validActionResultSummaryRef } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInteractionClient, PluginInteractionNextSteps, PluginInteractionStep } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_QUESTION_UNAVAILABLE_CODES, AGENT_QUESTION_TYPES, type AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AssistantCard } from "@molis-ai/molis-work-contracts/services/assistant";
import { currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { agentQuestionView } from "./agent-question-card.js";
import { CARD_RESULT_OPEN, cardOutcomeSteps, interactionNextSteps } from "./agent-next-steps.js";
import { assistantCardView } from "./assistant/assistant-card-view.js";
import { installHostUiText } from "./ui-text-provider.js";
import { isWebLocale } from "./web-locale.js";
import { readText, pageLocale, runWithLocale } from "@molis-ai/molis-work-host-base";

const interactionErrors = defineErrorCodes("host", { plugin_interaction_invalid: "invalid" });

const CARD_STATUSES = new Set<unknown>(["ready", "needs-input", "running", "done", "failed", "unknown", "stale", "dismissed"]);
const EFFECTS = new Set<unknown>(EFFECT_CLASSES);
const CARD_INPUTS = new Set<unknown>(["date", "datetime"]);
const QUESTION_TYPES = new Set<unknown>(AGENT_QUESTION_TYPES);
const fieldsOf = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown) => typeof value === "string";
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const optionalText = (item: Record<string, unknown>, keys: readonly string[]) => keys.every(key => item[key] === undefined || text(item[key]));
const optionalBoolean = (item: Record<string, unknown>, keys: readonly string[]) => keys.every(key => item[key] === undefined || typeof item[key] === "boolean");
const optionalNumber = (item: Record<string, unknown>, keys: readonly string[]) => keys.every(key => item[key] === undefined || number(item[key]));
const choice = (value: unknown) => { const item = fieldsOf(value); return !!item && text(item.value) && text(item.label); };
const cardFieldOf = (value: unknown) => { const item = fieldsOf(value); return !!item && text(item.key) && text(item.label) && text(item.value) && typeof item.editable === "boolean"
  && (item.raw === undefined || text(item.raw)) && (item.options === undefined || Array.isArray(item.options) && item.options.every(choice)) && (item.input === undefined || CARD_INPUTS.has(item.input)); };
const missingOf = (value: unknown) => { const item = fieldsOf(value); return !!item && text(item.field) && text(item.question); };
const presentationOf = (value: unknown) => { const item = fieldsOf(value); if (!item || !text(item.summary)) return false;
  if (item.summary_text !== undefined && !validActionResultSummaryRef(item.summary_text)) return false;
  if (item.title !== undefined && !text(item.title) || item.text !== undefined && !text(item.text)) return false;
  if (item.link === undefined) return true; const link = fieldsOf(item.link); return !!link && text(link.label) && text(link.href); };
const originOf = (value: unknown) => { if (value === undefined) return true; const item = fieldsOf(value); return !!item && text(item.surface) && (item.title === undefined || text(item.title)); };
const sourceObjectOf = (value: unknown) => { if (value === undefined) return true; const item = fieldsOf(value); return !!item && text(item.kind) && text(item.id)
  && (item.version === undefined || item.version === null || text(item.version) || number(item.version)) && (item.title === undefined || text(item.title)); };
/**
 * A card's outcome as a plugin hands it over: its own words as they came, or one of the platform's shared words the SDK's card rules
 * write (`common.*`). Never another owner's key: a plugin does not show its words as another's.
 */
const outcomeOf = (value: unknown) => { if (value === undefined) return true; const item = fieldsOf(value); return !!item && textRefProblems(item, { owned: true }).length === 0
  && (item.literal !== undefined || item.owner === "workbench" && text(item.key) && (item.key as string).startsWith("common.")); };
const questionDefaultOf = (value: unknown) => value === undefined || text(value) || number(value) || Array.isArray(value) && value.every(number);
const agentOptionOf = (value: unknown) => { const item = fieldsOf(value); return !!item && number(item.index) && text(item.label)
  && (item.description === undefined || text(item.description)) && (item.recommended === undefined || typeof item.recommended === "boolean"); };
const agentQuestionOf = (value: unknown) => { const item = fieldsOf(value); return !!item && number(item.index) && text(item.prompt) && QUESTION_TYPES.has(item.type)
  && typeof item.required === "boolean" && Array.isArray(item.options) && item.options.every(agentOptionOf) && typeof item.multiple === "boolean" && typeof item.allow_other === "boolean"
  && optionalText(item, ["id", "help", "unit"]) && optionalBoolean(item, ["multiline", "integer"]) && optionalNumber(item, ["max_count"])
  && questionDefaultOf(item.default) && (item.min === undefined || text(item.min) || number(item.min)) && (item.max === undefined || text(item.max) || number(item.max))
  && (item.ref_kinds === undefined || Array.isArray(item.ref_kinds) && item.ref_kinds.every(text)); };

/**
 * Validate fields and nested values before preparing the view. The status and effect of a card select its controls.
 * The SDK escapes the display text when the plugin renders the view.
 */
function question(value: unknown): AgentPendingQuestion {
  const given = fieldsOf(value);
  if (!given || !text(given.pending_id) || !text(given.kind) || !text(given.prompt) || !Array.isArray(given.options) || !given.options.every(choice)
    || typeof given.allows_free_text !== "boolean" || !optionalNumber(given, ["pending_revision", "sequence"]) || !optionalBoolean(given, ["answerable"])
    || (given.parked !== undefined && given.parked !== true) || !optionalText(given, ["unavailable_reason"])
    || (given.unavailable_code !== undefined && !AGENT_QUESTION_UNAVAILABLE_CODES.some(code => code === given.unavailable_code))
    || (given.questions !== undefined && !(Array.isArray(given.questions) && given.questions.every(agentQuestionOf))))
    throw interactionErrors.plugin_interaction_invalid("Invalid plugin question card or nested question", { key: "common.error.invalid" });
  return value as AgentPendingQuestion;
}
function card(value: unknown): AssistantCard {
  const given = fieldsOf(value);
  if (!given || !text(given.card_id) || !text(given.title) || !text(given.summary) || !text(given.provider) || !text(given.capability_title)
    || !CARD_STATUSES.has(given.status) || !EFFECTS.has(given.effect) || !Array.isArray(given.fields) || !given.fields.every(cardFieldOf)
    || !Array.isArray(given.missing) || !given.missing.every(missingOf) || (given.presentation !== undefined && !presentationOf(given.presentation))
    || !originOf(given.from) || !sourceObjectOf(given.source_object) || !outcomeOf(given.outcome))
    throw interactionErrors.plugin_interaction_invalid("Invalid plugin action card or nested field", { key: "common.error.invalid" });
  return value as AssistantCard;
}
function steps(value: unknown): PluginInteractionNextSteps {
  const given = fieldsOf(value), followUps = given?.follow_ups;
  if (!given || !Array.isArray(given.questions) || !Array.isArray(given.cards) || (given.finished !== undefined && typeof given.finished !== "boolean")
    || (followUps !== undefined && !(Array.isArray(followUps) && followUps.every(step => { const item = fieldsOf(step); return item && text(item.id) && text(item.label) && text(item.source); }))))
    throw interactionErrors.plugin_interaction_invalid("Invalid plugin next steps or follow-up", { key: "common.error.invalid" });
  return { questions: given.questions.map(question), cards: given.cards.map(card), finished: given.finished === true,
    ...(Array.isArray(followUps) ? { follow_ups: followUps as PluginInteractionStep[] } : {}) };
}

/**
 * Resolve the labels in the caller's language or, for a route, in the requesting page's language.
 */
function inCallLanguage<T>(prepare: () => T): Promise<T> {
  const scope = currentPluginInvocation(), locale = scope ? scope.caller.locale : pageLocale();
  return Promise.resolve().then(() => {
    installHostUiText();
    return runWithLocale(locale !== undefined && isWebLocale(locale) ? locale : "zh", prepare);
  });
}

/**
 * `services.interaction` (PG-062): the question card, the action card and the next-step row a plugin's own page shows for an
 * Agent's round, using the same labels and controls as the Assistant (specs/ai-interaction-experience A1, H2, AC-25). It reads only what the plugin
 * passes and writes nothing, so every activation gets it without a permission (S-56). One frozen object, shared by every activation.
 */
export const pluginInteraction = Object.freeze<PluginInteractionClient>({
  question: (value, options) => inCallLanguage(() => agentQuestionView(question(value), readText, undefined, undefined, options?.reask === true)),
  card: (value, options) => inCallLanguage(() => assistantCardView(card(value), readText, undefined, options?.redo === true)),
  nextSteps: value => inCallLanguage(() => {
    const input = steps(value);
    // Once the round is over, the result of its card that ran last, pressed by the selector its page keeps the card under.
    const ran = input.finished ? cardOutcomeSteps(input.cards, "", readText, item => `[data-card=${JSON.stringify(item.card_id)}] [data-ix-press=${JSON.stringify(CARD_RESULT_OPEN)}]`) : [];
    const all = interactionNextSteps(input.questions, input.cards, [], [...ran, ...(input.follow_ups ?? [])], readText);
    return { steps: all, label: uiText.text("workbench.plugin-interaction.next") };
  }),
});
