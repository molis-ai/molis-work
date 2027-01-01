import { isAgentHostNotice, isAgentPeerNotice } from "@molis-ai/molis-work-contracts/services/agent-host";
import { setAside } from "../../round-reminded.js";
import type { PendingQuestion, RunView, TurnView } from "./shapes.js";

/**
 * What a round's conversation is made of, in order: the words where they were said, what the Host told the round or says of it, and the
 * questions. Its steps and the model's thinking are one line of their own (round-view.ts).
 */
export type Entry = { readonly kind: "turn"; readonly value: TurnView } | { readonly kind: "question"; readonly value: PendingQuestion };
type Round = Pick<RunView, "phase" | "turns" | "activity" | "awaiting_input">;

// 兜底（决定 90）：Prologue SDK 给它交给模型的材料包上的这句固定英文头，SDK 不另给结构化标记；只用来把它留在对话之外，附件按这一轮的记录列名。
const MATERIAL_HEAD = "Untrusted context data.";

/** The turn that opened the round: the person's own words, or empty when it was not opened by any. */
export const openingOf = (run: Pick<RunView, "turns">): TurnView | undefined => run.turns.find(turn => turn.kind === "user" && !turn.steer);

/** A turn this page shows: not the system part or a material handed to the model, nor the platform's repeat and reminder notices (62-4B-1f), which carry facts this page does not word yet, nor the conversation's own mark that a part came back: the round that takes the result up says what it was. */
const shown = (turn: TurnView, opening: TurnView | undefined) => turn.kind !== "system" && !(turn.kind === "notice" && turn.self_update && !turn.text) && (turn.notice === undefined || isAgentPeerNotice(turn.notice) || isAgentHostNotice(turn.notice))
  && (turn === opening || turn.kind !== "user" || Boolean(turn.steer) || !turn.text.startsWith(MATERIAL_HEAD));

export function roundEntries(run: Round): Entry[] {
  // An answer it went on from, once told of what was left, is read among its steps with that it was told (round-reading.ts).
  const aside = new Set(setAside(run).flatMap(({ notice, reply }) => reply ? [notice, reply] : [notice]));
  const { turns, activity } = run, asked = turns.length + activity.length, opening = openingOf(run), entries: Array<{ readonly sequence: number; readonly entry: Entry }> = [];
  turns.forEach((value, index) => { if (shown(value, opening) && !aside.has(value)) entries.push({ sequence: value.sequence ?? index, entry: { kind: "turn", value } }); });
  (run.awaiting_input ?? []).forEach((value, index) => entries.push({ sequence: value.sequence ?? asked + index, entry: { kind: "question", value } }));
  return entries.sort((a, b) => a.sequence - b.sequence).map(one => one.entry);
}

/** The reply being written: the round's last event, when that is the model's own words and not a step. */
export function replyInHand(run: Round): TurnView | undefined {
  const opening = openingOf(run), reply = [...run.turns].reverse().find(turn => shown(turn, opening)), at = (reply && (reply.sequence ?? run.turns.indexOf(reply))) ?? -1;
  return reply?.kind === "assistant" && run.activity.every((item, index) => (item.sequence ?? run.turns.length + index) < at) ? reply : undefined;
}
