import type { AgentReviewRow } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ComputerState, ComputerControlMode } from "@molis-ai/molis-work-contracts/services/computer";
import { attentionStore } from "../../attention-store.js";
import { bindReviewCard } from "../review-card.js";
import { surfaceReviews } from "../reviews.js";

interface ComputerReviews {
  state(): ComputerState | null;
  visible(): boolean;
  sayError(error: unknown, fallback?: string): void;
  routePrefix: string;
  approval: HTMLElement;
}

/** The computer's approval card: an app can be allowed for good when the step names one, and only the round holding the computer asks here. */
export function bindComputerReviews({ state, visible, sayError, routePrefix, approval }: ComputerReviews) {
  let lastMode: ComputerControlMode = "idle",
    lastSession: string | null = null;
  const card = bindReviewCard({
    tab: "computer",
    approval,
    routePrefix,
    answerAttribute: "data-computer-review",
    visible,
    held: () => ["taken-over", "paused"].includes(state()?.control?.mode ?? "")
      ? globalThis.t.text("workbench.side-panel-computer.while-have-paused-taken-over-step-will-not") : "",
    read: async (again) => {
      // Only the round holding the computer, so another project's round never shows its card here. It may be of another project, so it is asked for by itself.
      const holder = state()?.control?.session_id;
      return surfaceReviews(holder
        ? (await molisWorkRequest<{ reviews?: AgentReviewRow[] }>(`${routePrefix}/api/agent/reviews?status=pending&run_session_id=${encodeURIComponent(holder)}`)).reviews ?? []
        : await attentionStore().reviews(routePrefix, again), "app");
    },
    lasting: (row) => row.request.document.round_allow
      ? { action: "approve-permanent", label: globalThis.t.text("workbench.side-panel-computer.allow-permanent") } : null,
    fail: sayError,
  });
  return {
    decide: card.decide,
    follow: () => {
      const mode = state()?.control?.mode || "idle",
        session = state()?.control?.session_id || null;
      // In sight already it takes its room too, unless it only goes on from where the person handed it back.
      if (mode === "assistant" && (lastMode !== "assistant" || session !== lastSession) && (!["paused", "taken-over"].includes(lastMode) || !visible()))
        document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "computer", roomy: true } }));
      const changed = mode !== lastMode || session !== lastSession;
      lastMode = mode;
      lastSession = session;
      if (changed) card.redraw();
      if (changed || !card.everRead) void card.refresh(true);
    },
  };
}
