import { isTerminalEventType, type ModelEvent } from "@prologue/sdk";
import type { AgentReviewLaterAnswer } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { DecisionBoundary } from "../review-helpers.js";

export interface AskedStep { readonly id: string; readonly name: string; readonly input: unknown }
export type GivenAnswer = AgentReviewLaterAnswer & { readonly actor_id: string; readonly boundary?: DecisionBoundary };
interface Asked { readonly steps: Map<string, AskedStep>; readonly answers: Map<string, GivenAnswer> }

/**
 * What each round under way has asked for and not had yet, in the order it asked. The runtime makes changes one after another and asks about each as its
 * turn comes, so the card of the first knows the others of its kind only from here, and what the person answered to those waits here for their turn
 * (decision 143 ③). Nothing of it outlives the round.
 */
export class LaterSteps {
  readonly #runs = new Map<string, Asked>();

  observe(run: string, event: ModelEvent): void {
    if (isTerminalEventType(event.type)) { this.#runs.delete(run); return; }
    if (event.type === "tool-call") {
      let asked = this.#runs.get(run);
      if (!asked) this.#runs.set(run, asked = { steps: new Map(), answers: new Map() });
      asked.steps.set(event.call.id, { id: event.call.id, name: event.call.name, input: event.call.input });
    } else if (event.type === "tool-result") {
      const asked = this.#runs.get(run);
      asked?.steps.delete(event.callId); asked?.answers.delete(event.callId);
    }
  }

  after(run: string, step: string): AskedStep[] {
    const steps = [...this.#runs.get(run)?.steps.values() ?? []], at = steps.findIndex(({ id }) => id === step);
    return at < 0 ? [] : steps.slice(at + 1);
  }

  keep(run: string, answers: readonly AgentReviewLaterAnswer[], actor_id: string, boundary?: DecisionBoundary): void {
    const asked = this.#runs.get(run);
    for (const answer of answers) if (asked?.steps.has(answer.step_id)) asked.answers.set(answer.step_id, { ...answer, actor_id, ...(boundary ? { boundary } : {}) });
  }

  /** Drop kept later-step answers for specific steps (on first-step rollback) or the entire run (on round end/dispose). */
  drop(run: string, stepIds?: readonly string[]): void {
    if (!stepIds) { this.#runs.delete(run); return; }
    const answers = this.#runs.get(run)?.answers;
    for (const stepId of stepIds) answers?.delete(stepId);
  }

  /** The answer given beforehand, once. */
  take(run: string, step: string): GivenAnswer | undefined {
    const answers = this.#runs.get(run)?.answers, answer = answers?.get(step);
    answers?.delete(step);
    return answer;
  }
}
