import type { BackgroundTaskRow, BackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";

/**
 * An answer the owner accepted keeps its control busy until a read started after it asks that owner again: the task changes on
 * its owner's side, so until then the page still shows the question or command just answered (WLN-34, WLN-10). A read that
 * cannot reach that owner, or a slice of another one, keeps it busy; the next read that does lets it go, and the control shows
 * whatever the owner offers then.
 */
export function acceptedAnswers() {
  const accepted = new Map<string, { afterSequence: number | null; afterTime: number; source: BackgroundTaskRow["source"] }>();
  const readSequence = () => (globalThis as { molisWorkAttentionSequence?: () => number }).molisWorkAttentionSequence?.();
  return {
    has: (key: string) => accepted.has(key),
    accept(key: string, source: BackgroundTaskRow["source"]): void {
      const current = readSequence();
      accepted.set(key, { afterSequence: typeof current === "number" ? current : null, afterTime: performance.now(), source });
    },
    /** `sources`: the task sources the read asked again; absent, all of them. */
    observe(issues: BackgroundTasksReadResult["issues"], started: number, sequence?: number, sources?: readonly BackgroundTaskRow["source"][]): boolean {
      let changed = false;
      for (const [key, answer] of accepted) {
        const fresher = answer.afterSequence !== null && typeof sequence === "number" ? sequence > answer.afterSequence : started > answer.afterTime;
        if (!fresher) continue;
        const { provider_id, capability_id } = answer.source;
        if (sources && !sources.some(source => source.provider_id === provider_id && source.capability_id === capability_id)) continue;
        if (issues.some(({ source }) => source.provider_id === provider_id && source.capability_id === capability_id)) continue;
        accepted.delete(key);
        changed = true;
      }
      return changed;
    },
  };
}
export type AcceptedAnswers = ReturnType<typeof acceptedAnswers>;
