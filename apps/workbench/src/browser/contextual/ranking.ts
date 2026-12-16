import type { ContextualJudgeResponse } from "@molis-ai/molis-work-contracts/services/contextual";
import { SELECTION_PAUSE_MS, type Bar } from "./bar.js";
import type { Candidates } from "./candidates.js";
import type { ActiveFocus, ShowError } from "./types.js";

/** One lifetime covers the independent rules and judgment requests for this focus. */
export function rank(candidates: Candidates, current: ActiveFocus, bar: Bar, error: ShowError) {
  const controller = new AbortController(), { signal } = controller;
  const writing = current.focus.activity === "editing";
  let rulesTimer: ReturnType<typeof setTimeout> | undefined;
  let judgment: "pending" | "failed" | "done" = "pending";
  const matches = (out: ContextualJudgeResponse) => !signal.aborted && out.plan.context_id === current.focus.context_id;

  function rules() {
    rulesTimer = undefined;
    if (signal.aborted) return;
    void candidates.rules(current, signal).then(out => {
      if (matches(out) && judgment !== "done") bar.render(out, current, judgment === "failed" ? "failed" : "candidates");
    }).catch(reason => { if (!signal.aborted && judgment !== "done") error(reason); });
  }

  async function judge() {
    if (signal.aborted) return;
    try {
      const out = await candidates.judge(current, signal);
      if (!matches(out)) return;
      judgment = "done";
      bar.render(out, current, "judged");
    } catch (reason) {
      if (signal.aborted || (reason as Error)?.name === "AbortError") return;
      judgment = "failed";
      bar.judgeFailed(current);
    }
  }

  // A DOM reader has already waited 120 ms. Editors that report directly start here.
  if (writing) rulesTimer = setTimeout(rules, 400);
  else rules();
  const timer = setTimeout(judge, writing ? 900 : SELECTION_PAUSE_MS);
  return {
    cancel() {
      clearTimeout(timer);
      clearTimeout(rulesTimer);
      controller.abort();
    },
    flush() {
      if (rulesTimer === undefined) return;
      clearTimeout(rulesTimer);
      rules();
    },
  };
}
