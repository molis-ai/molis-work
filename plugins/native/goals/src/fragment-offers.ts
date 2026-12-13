import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { goalEntryActions } from "./contract/goal-entry-actions.js";
import { GOALS_PLUGIN_ID } from "./identity.js";
import {
  FRAGMENT_ANY_OBJECT, defineFragmentOffersAction, type FragmentActionOffer, type FragmentOfferChoice, type FragmentOffersInput,
} from "@molis-ai/molis-work-contracts/platform/actions";

/** R8 product preset (A4 #27): progress needs a task or list in a Goal. The same query prepares the split proposal intake. */
const GOALS_FRAGMENT_CHOICES: readonly FragmentOfferChoice[] = [
  { offer_id: "progress", title: "记录进展", intent: "advance", apply: "record", hint: "Record this completed step as progress on the goal it belongs to.",
    title_text: { key: "goals.event-document-model.record-progress" }, hint_text: { key: "goals.split.progress-hint" },
    action: { capability_id: "goals.progress.record" }, granularities: ["range", "block"], roles: ["task", "list"], belongs_to: ["goal"] },
];

export const goalsFragmentOffersAction = defineFragmentOffersAction("goals.fragment.offers", [FRAGMENT_ANY_OBJECT], "选中的内容可以推进的目标", ["goals:read"], GOALS_FRAGMENT_CHOICES);

interface GoalsFragmentPorts {
  /** The Goal's current event cursor, or null when it is gone or not readable here. */
  cursor(goalId: string): number | null;
}

/** The Goal the passage's object belongs to, when the page says it is one of this plugin's Goals. */
export const owningGoal = (fragment: FragmentOffersInput["fragment"]) => {
  const owner = fragment.belongs_to;
  return owner?.plugin_id === GOALS_PLUGIN_ID && owner.kind === "goal" ? { id: owner.id, title: owner.title } : undefined;
};

export function prepareGoalsFragmentOffers(input: FragmentOffersInput, ports: GoalsFragmentPorts): FragmentActionOffer[] {
  const { fragment, request_id } = input;
  const goal = owningGoal(fragment);
  const offers: FragmentActionOffer[] = [];
  if (fragment.granularity !== "word" && fragment.granularity !== "objects" && fragment.targets.some(target => target.text.trim())) {
    const split = goalEntryActions.fragmentSplit;
    const summary = t.text("goals.split.proposal", { source: fragment.object.title || t.text("goals.split.selection") });
    offers.push({ offer_id: split.action.intake.intake_id, title: t.text("goals.actions.fragment-split.title"),
      action: { capability_id: split.capability_id }, input: { fragment, summary, idempotency_key: request_id },
      summary, editable: ["summary"] });
  }
  const done = fragment.targets.find(target => target.role === "task" || target.role === "list")?.text.trim();
  const cursor = goal && done ? ports.cursor(goal.id) : null;
  if (goal && done && cursor !== null) {
    const summary = t.text("goals.split.completed", { text: done });
    offers.push({ offer_id: "progress", title: t.text("goals.event-document-model.record-progress"), action: { capability_id: "goals.progress.record" },
      input: { goal_id: goal.id, idempotency_key: request_id, based_on_cursor: cursor, summary },
      summary: t.text("goals.split.record-progress", { goal: goal.title, progress: summary }), editable: ["summary", "next_step"] });
  }
  return offers;
}
