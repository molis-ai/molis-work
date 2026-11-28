/**
 * The upstream in the page's own words (user 2026-10-23 ⑧): the view gives its name and how far ahead and behind, and the page
 * says it. Empty when there is no upstream.
 */
export function sayUpstream(text: (value: string, values?: Record<string, string | number>) => string, upstream: { name: string; ahead: number; behind: number } | null): string {
  if (!upstream) return "";
  const { name, ahead, behind } = upstream;
  return text(ahead > 0 && behind > 0 ? "git.upstream.both" : ahead > 0 ? "git.upstream.ahead" : behind > 0 ? "git.upstream.behind" : "git.upstream.synced", { upstream: name, ahead, behind });
}

/**
 * The key of Git's sentence for how a stage or unstage review ended. A result carries it as its `summary`; the page draws the sentence from the
 * result's own outcome, action and reconciliation, so a result saved earlier reads the same way, in the viewer's language.
 */
export function indexResultKey(outcome: string, action: "stage" | "unstage", reconciled: boolean): string {
  switch (outcome) {
    case "succeeded": return action === "stage" ? "git.result.summary.staged" : "git.result.summary.unstaged";
    case "denied": return "git.result.summary.denied";
    case "cancelled": return "git.result.summary.cancelled";
    case "expired": return "git.result.summary.expired";
    default: return reconciled ? "git.result.summary.reconciled" : "git.result.summary.failed";
  }
}
