import type { AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";

/** A turn of a round as far as this needs it. */
export interface SaidTurn { readonly kind: string; readonly text?: string; readonly sequence?: number; readonly reminder?: AgentTurnView["reminder"] }

/**
 * What a round had said when it was about to end and the platform told it of what was left (115-7). It went on from there and answered anew, so only its
 * last answer stands in the conversation; the earlier one, and that it was told, are read among its steps. While no later answer is there, nothing is
 * set aside: what was said is still all there is.
 */
export function setAside<Turn extends SaidTurn>({ turns, activity }: { readonly turns: readonly Turn[]; readonly activity: readonly { readonly sequence?: number }[] }): { readonly notice: Turn; readonly at: number; readonly reply?: Turn }[] {
  const placed = turns.map((turn, index) => ({ turn, at: turn.sequence ?? index })), steps = activity.map((item, index) => item.sequence ?? turns.length + index);
  const said = placed.filter(({ turn }) => turn.kind === "assistant" && turn.text?.trim());
  return placed.flatMap(({ turn: notice, at }) => {
    if (notice.reminder?.kind !== "unsettled" || !said.some(one => one.at > at)) return [];
    const reply = said.filter(one => one.at < at).at(-1);
    // Words with a step after them were said on the way, not as an end.
    return [{ notice, at, ...(reply && !steps.some(step => step > reply.at && step < at) ? { reply: reply.turn } : {}) }];
  });
}
