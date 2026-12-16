import type { ContextualJudgeRequest } from "@molis-ai/molis-work-contracts/services/contextual";
import type { ContextApi } from "./api.js";
import type { Bar } from "./bar.js";
import type { Landing } from "./landing.js";
import type { ActiveFocus } from "./types.js";

/** Read the current pins, previous row and landing at request time, including the later Jev call. */
export function createCandidates(api: ContextApi, bar: Bar, landing: Landing) {
  let recent: string[] = [];
  const dismissed = new Map<string, Set<string>>();

  function request({ source, focus }: ActiveFocus): ContextualJudgeRequest {
    const previous = bar.plan;
    return { pane_id: source.pane, focus, recent: [...recent], pinned: bar.pinned(),
      ...(previous ? { previous: { context_id: previous.context_id, primary: [...previous.primary] } } : {}),
      dismissed: [...(dismissed.get(focus.context_id) ?? [])], ...landing.forFocus(focus) };
  }

  function dismiss({ source, focus }: ActiveFocus) {
    if (!bar.plan?.primary.length) return;
    const keys = dismissed.get(focus.context_id) ?? new Set<string>();
    for (const key of bar.plan.primary) {
      keys.add(key);
      void api.signal(source.pane, focus, key, "ignored");
    }
    dismissed.set(focus.context_id, keys);
    if (dismissed.size > 50) dismissed.delete(dismissed.keys().next().value!);
  }

  return {
    rules: (current: ActiveFocus, signal: AbortSignal) => api.candidates(request(current), signal),
    judge: (current: ActiveFocus, signal: AbortSignal) => api.judge(request(current), signal),
    remember(key: string) { recent = [key, ...recent.filter(item => item !== key)].slice(0, 3); },
    dismiss,
  };
}

export type Candidates = ReturnType<typeof createCandidates>;
