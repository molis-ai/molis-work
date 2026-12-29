import type { MemoryBoardRow, MemoryCandidate } from "@molis-ai/molis-work-contracts/services/memory";

type Original = Pick<MemoryBoardRow, "text" | "version" | "state" | "expires_at">;

/** Only a comparison the person can see offers an update. A formed suggestion cannot move to another version. */
export function correctionWords(say: typeof globalThis.t.text, suggestion: Pick<MemoryCandidate, "text" | "fixed_target_version">, old: Original) {
  const expired = suggestion.fixed_target_version !== undefined && suggestion.fixed_target_version !== old.version;
  const past = !!old.expires_at && Date.parse(old.expires_at) <= Date.now();
  const canUpdate = !expired && !past;
  return {
    title: say(canUpdate ? "workbench.memory-page.ask-replace" : "workbench.memory-page.compare-original", { old: old.text, text: suggestion.text }),
    note: expired ? say("workbench.memory.error.correction-expired") : past ? say("workbench.memory-page.away-expired")
      : old.state === "disabled" ? say("workbench.memory-page.correction-away") : "",
    canUpdate,
  };
}
