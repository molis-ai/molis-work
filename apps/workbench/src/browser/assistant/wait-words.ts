import type { AssistantWaitView } from "@molis-ai/molis-work-contracts/services/assistant";

const say: typeof globalThis.t.text = (key, args) => globalThis.t.text(key, args);

/** What a wait comes down to for the person: why it stands, and whether they have to do something about it. */
export type WaitStands = "waiting" | "cant-tell" | "account" | "thing" | Exclude<AssistantWaitView["stands"], "waiting">;
export function waitStands({ stands, changes }: AssistantWaitView): WaitStands {
  if (stands !== "waiting") return stands;
  const cut = changes.find(({ cut_off }) => cut_off)?.cut_off;
  return cut ?? (changes.some(({ problem }) => problem === "no_model") ? "cant-tell" : "waiting");
}
const NEEDS: ReadonlySet<WaitStands> = new Set(["cant-tell", "account", "thing", "expired", "unread", "blocked"]);
export const waitNeedsPerson = (wait: AssistantWaitView): boolean => NEEDS.has(waitStands(wait));

/** What the board says of the step that waits, after its name. */
export function waitOnBoard(wait: AssistantWaitView): string {
  switch (waitStands(wait)) {
    case "waiting": case "here": case "paused": return say("workbench.assistant-wait.board", { what: wait.reason });
    case "cant-tell": return say("workbench.assistant-wait.board-cant-tell");
    case "account": case "thing": return say("workbench.assistant-wait.board-cut-off");
    case "expired": return say("workbench.assistant-wait.board-expired");
    case "unread": case "blocked": return say("workbench.assistant-board.waiting");
  }
}
