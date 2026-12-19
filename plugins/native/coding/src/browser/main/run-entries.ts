import { isAgentHostNotice, isAgentPeerNotice } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ActivityView, ChangeView, PendingQuestion, RunView, TurnView } from "./shapes.js";

/**
 * What a round's conversation is made of, in order. Its steps are one group, at the place of the first; the words between them stay
 * where they were said, and so does what the Host told the round or says of it. The model's thinking is a group of its own.
 */
export type Group =
  | { readonly kind: "turn"; readonly value: TurnView }
  | { readonly kind: "steps"; readonly values: ActivityView[]; readonly changes: readonly ChangeView[] }
  | { readonly kind: "thinking"; readonly values: ActivityView[] }
  | { readonly kind: "question"; readonly value: PendingQuestion };

const THINKING = "reasoning";

/** A turn this page shows: not the system part, nor the platform's repeat and reminder notices (62-4B-1f), which carry facts this page does not word yet. */
const shown = (turn: TurnView) => turn.kind !== "system" && (turn.notice === undefined || isAgentPeerNotice(turn.notice) || isAgentHostNotice(turn.notice));

export function groupEntries(run: RunView): Group[] {
  const { turns, activity } = run, asked = turns.length + activity.length;
  const steps: Extract<Group, { kind: "steps" }> = { kind: "steps", values: [], changes: run.turn_changes ?? [] }, thinking: Extract<Group, { kind: "thinking" }> = { kind: "thinking", values: [] };
  const entries: Array<{ readonly sequence: number; readonly group: Group }> = [];
  turns.forEach((value, index) => {
    const sequence = value.sequence ?? index;
    if (!shown(value)) return;
    entries.push({ sequence, group: { kind: "turn", value } });
  });
  activity.forEach((value, index) => {
    const group = value.name === THINKING ? thinking : steps;
    if (!group.values.length) entries.push({ sequence: value.sequence ?? turns.length + index, group });
    group.values.push(value);
  });
  (run.awaiting_input ?? []).forEach((value, index) => entries.push({ sequence: value.sequence ?? asked + index, group: { kind: "question", value } }));
  return entries.sort((a, b) => a.sequence - b.sequence).map(entry => entry.group);
}

/** The reply being written: the round's last event, when that is the model's own words and not a step. */
export function replyInHand(run: RunView): TurnView | undefined {
  const reply = [...run.turns].reverse().find(shown), at = (reply && (reply.sequence ?? run.turns.indexOf(reply))) ?? -1;
  return reply?.kind === "assistant" && run.activity.every((item, index) => (item.sequence ?? run.turns.length + index) < at) ? reply : undefined;
}
