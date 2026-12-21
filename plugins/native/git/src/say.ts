/**
 * The key of Git's sentence for how a stage or unstage review ended. A result carries it as its `summary`; the page draws the sentence from the
 * result's own outcome, action and reconciliation, so a result saved earlier reads the same way, in the viewer's language.
 */
export function indexResultKey(outcome: string, action: "stage" | "unstage", reconciled: boolean): string {
  switch (outcome) {
    case "succeeded": return action === "stage" ? "git.result.summary.staged" : "git.result.summary.unstaged";
    case "denied": return "git.result.summary.denied";
    case "cancelled": return "git.result.summary.cancelled";
    default: return reconciled ? "git.result.summary.reconciled" : "git.result.summary.failed";
  }
}
