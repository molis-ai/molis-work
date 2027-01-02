import { isTerminalOrReconcilingAgentPhase, type AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";

/** A turn of a round as far as this needs it. */
export interface SaidTurn { readonly kind: string; readonly text?: string; readonly sequence?: number; readonly reminder?: AgentTurnView["reminder"] }

/**
 * What a round had said when it was about to end and the platform told it of what was left (115-7), or of what another AI found in its work (115-8). It went on from there and answered anew, so only its
 * last answer stands in the conversation; the earlier one, and that it was told, are read among its steps. Words it said on the way are no answer, and
 * which they are is known once the round is over: until then, and where it was cut off before it answered anew, nothing is set aside.
 */
export function setAside<Turn extends SaidTurn>({ phase, turns, activity }: { readonly phase: string; readonly turns: readonly Turn[]; readonly activity: readonly { readonly sequence?: number }[] }): { readonly notice: Turn; readonly at: number; readonly reply?: Turn }[] {
  if (!isTerminalOrReconcilingAgentPhase(phase)) return [];
  const placed = turns.map((turn, index) => ({ turn, at: turn.sequence ?? index })), steps = activity.map((item, index) => item.sequence ?? turns.length + index);
  const said = placed.filter(({ turn }) => turn.kind === "assistant" && turn.text?.trim());
  return placed.flatMap(({ turn: notice, at }) => {
    // Words with a step after them were said on the way, not as an end.
    if (notice.reminder?.kind !== "unsettled" && notice.reminder?.kind !== "second-look" || !said.some(one => one.at > at && !steps.some(step => step > one.at))) return [];
    const reply = said.filter(one => one.at < at).at(-1);
    return [{ notice, at, ...(reply && !steps.some(step => step > reply.at && step < at) ? { reply: reply.turn } : {}) }];
  });
}
