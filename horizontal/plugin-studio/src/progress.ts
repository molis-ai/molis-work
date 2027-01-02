import type { AgentGoalCheckResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentRoundOver, type AgentRunView, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type AgentCollaborationSessionView, type AgentPartQuestion, heldForPerson, openWaits } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { StudioPlan, StudioPlanChoice, StudioPlanState } from "./plan.js";
import type { StudioQaState } from "./qa.js";
import { toAnswer, toBringBack } from "./removed.js";

// How a draft's conversation stands, from what is on record: whether its team is at work, and what waits for the person. The page reads it, and so
// does whoever follows a draft without a page.

export interface StudioProgress {
  readonly session: AgentSessionView | null;
  readonly waits: AgentCollaborationSessionView | null;
  /** What it waits for goes on only once the person does: Molis Work was closed meanwhile. */
  readonly resting: boolean;
}

export const latestRound = ({ session }: Pick<StudioProgress, "session">, live?: AgentRunView | null): AgentRunView | null => live ?? session?.latest_run ?? null;

/** A round is on, or its team is still at work and it goes on by itself once they are done. */
export function working(facts: StudioProgress, live?: AgentRunView | null): boolean {
  const latest = latestRound(facts, live);
  if (facts.session?.recovery || facts.resting) return false;
  return latest !== null && !agentRoundOver(latest) || openWaits(facts.waits ?? undefined).some(one => !heldForPerson(one));
}

export type AskedQuestion = AgentPendingQuestion & { readonly part?: AgentPartQuestion };
/** What waits for the person's answer: the assistant's own questions, then its members'. */
export function asked({ waits, session }: Pick<StudioProgress, "session" | "waits">, live?: AgentRunView | null): AskedQuestion[] {
  const latest = latestRound({ session }, live), kept = session?.latest_run;
  // The stream only says that something is asked. What it asks, with the card for it, is read with the session.
  // One whose round was cut off with Molis Work can be answered no more: the round is gone on with first, and asks again what it still has to know.
  const own = !latest || agentRoundOver(latest) || session?.recovery ? [] : latest.awaiting_input.map(one => kept?.ref.run_id === latest.ref.run_id && kept.awaiting_input.find(({ pending_id }) => pending_id === one.pending_id) || one);
  return [...own, ...(waits?.asks ?? []).map(part => ({ ...part.question, part }))];
}

/** What still stands of a choice: only what the plan still offers in the same words. */
export function standingPicks(plan: StudioPlan, chosen: StudioPlanChoice): StudioPlanChoice {
  const later = (chosen.later ?? []).filter(id => plan.pages.some(page => page.id === id));
  const rules = Object.fromEntries(Object.entries(chosen.rules ?? {}).filter(([id, word]) => plan.rules.some(rule => rule.id === id && rule.choices.includes(word))));
  return { ...(plan.options.some(({ id }) => id === chosen.option) ? { option: chosen.option } : {}), ...(later.length ? { later } : {}), ...(Object.keys(rules).length ? { rules } : {}) };
}

/** The plan offers something to choose, and the person has not chosen what it offers now. */
export const toPick = ({ plan, chosen }: StudioPlanState): boolean => plan !== null && plan.options.length > 0 && chosen.option === undefined;
/** It was built and QA looked at it: what was made and checked without a choice has got past the ways to choose from. */
export const tried = ({ version, requirements }: Pick<StudioQaState, "version" | "requirements">): boolean => version !== null && requirements.some(({ result }) => result !== null);

/**
 * Whether the work is done: every requirement passed on the latest build. One that failed or that nobody checked sends the team on; where
 * only what cannot be verified here is left, it stops and the person is told, and that is never called passed. Nor is it done while a page has a
 * look of its own that nobody asked for, while the person's data would not come along as it is or the version could not take the installed one's place, or while something they have now is gone without
 * their word; once they were asked, it waits for that.
 */
export function studioQaVerdict({ version, requirements, drawn, moved, stops, removed, previous }: StudioQaState): AgentGoalCheckResult["status"] {
  if (previous || version === null || drawn.length || moved?.length || stops !== undefined || toBringBack(removed) || !requirements.length || requirements.some(({ result }) => result === null || result === "failed")) return "continue";
  return toAnswer(removed).length || requirements.some(({ result }) => result === "unverifiable") ? "park" : "met";
}

/**
 * Whether the team may stop. It also may where all that is left was checked time and again and did not pass (`stuck`): that is the person's to
 * settle. It is never called done for that, so nothing that waits for finished work goes on.
 */
export function studioTeamCheck(state: StudioQaState): AgentGoalCheckResult["status"] {
  const verdict = studioQaVerdict(state);
  return verdict === "continue" && studioQaVerdict({ ...state, requirements: state.requirements.map(one => one.stuck ? { ...one, result: "unverifiable" as const } : one) }) !== "continue" ? "park" : verdict;
}
