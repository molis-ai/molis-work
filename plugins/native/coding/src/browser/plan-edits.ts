import { changePlan, type CodingPlanChange, type CodingPlanContent } from "../plan-content.js";

interface PlanAt { readonly revision: number; readonly content: CodingPlanContent }

/**
 * A plan as the person has it on the page: what the server last had of it, with the changes still on their way made on top. Each answer of the
 * server is the whole plan as it is there, so what another window changed meanwhile comes along with it.
 */
export function planEdits(first: PlanAt) {
  let kept = first, late: PlanAt | undefined;
  const sent: CodingPlanChange[] = [];
  const newer = (next: PlanAt) => { if (next.revision >= kept.revision) kept = { revision: next.revision, content: next.content }; };
  return {
    now: (): PlanAt => ({ revision: kept.revision, content: sent.reduce((content, change) => { try { return changePlan(content, change); } catch { return content; } }, kept.content) }),
    /** One more change stands on the page; throws where the plan cannot take it. */
    add(change: CodingPlanChange) { changePlan(this.now().content, change); sent.push(change); },
    /** The server's answer to a change; none where it did not take it. */
    settled(change: CodingPlanChange, next?: PlanAt) {
      sent.splice(sent.indexOf(change), 1);
      if (next) newer(next);
      if (!sent.length && late) { newer(late); late = undefined; }
    },
    /** The plan as a reading has it. One made while changes are on their way may hold some of them already: it waits until they are answered. */
    told(next: PlanAt) { if (!sent.length) newer(next); else if (!late || next.revision >= late.revision) late = next; },
  };
}
export type PlanEdits = ReturnType<typeof planEdits>;
