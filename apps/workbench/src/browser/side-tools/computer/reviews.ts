import { escapeHtml as esc, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentReviewRow } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ComputerState, ComputerControlMode } from "@molis-ai/molis-work-contracts/services/computer";
import { attentionStore } from "../../attention-store.js";
import { aiName, reviewFieldText, reviewWordsText, surfaceReviews, type SurfaceReview } from "../reviews.js";

interface ComputerReviews {
  state(): ComputerState | null;
  visible(): boolean;
  sayError(error: unknown): void;
  routePrefix: string;
  approval: HTMLElement;
}

export function bindComputerReviews({ state, visible, sayError, routePrefix, approval }: ComputerReviews) {
  const deciding = new Set<string>();
  let lastMode: ComputerControlMode = "idle",
    lastSession: string | null = null,
    reviewRead = 0;
  let reviewing: string | null = null,
    reviewMode: string | null = null,
    reviewVersion: string | null = null;
  const follow = () => {
    const mode = state()?.control?.mode || "idle",
      session = state()?.control?.session_id || null;
    if (mode === "assistant" && (lastMode !== "assistant" || session !== lastSession) && !visible())
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "computer" } }));
    if (mode !== lastMode || session !== lastSession || !reviewRead) void readReviews(true);
    lastMode = mode;
    lastSession = session;
  };
  const readReviews = async (again = false) => {
    const read = ++reviewRead;
    let rows;
    try {
      // Only the round holding the computer, so another project's round never shows its card here. It may be of another project, so it is asked for by itself.
      const holder = state()?.control?.session_id;
      const waiting = holder
        ? (await molisWorkRequest<{ reviews?: AgentReviewRow[] }>(routePrefix + "/api/agent/reviews?status=pending&run_session_id=" + encodeURIComponent(holder))).reviews ?? []
        : await attentionStore().reviews(routePrefix, again);
      rows = surfaceReviews(waiting, "app");
    } catch {
      /* Keep the visible card when a read fails. */
    }
    if (read === reviewRead && rows) renderApproval(rows[0] || null);
  };
  document.addEventListener("molis-work:attention", () => void readReviews());
  const renderApproval = (row: SurfaceReview | null) => {
    const focused = approval.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    if (!row) {
      if (focused) {
        document.querySelector<HTMLElement>("[data-side-block=computer] [data-side-fold]")?.focus({ preventScroll: true });
      }
      approval.hidden = true;
      approval.innerHTML = "";
      reviewing = null;
      reviewMode = null;
      return;
    }
    const held = state()?.control?.mode === "taken-over" || state()?.control?.mode === "paused";
    const mode = JSON.stringify([held, row.decisions, row.request.reference.version]);
    const same = reviewing === row.request.review_id;
    if (same && reviewMode === mode) return;
    reviewing = row.request.review_id;
    reviewMode = mode;
    reviewVersion = row.request.reference.version;
    const doc = row.request.document,
      fields = doc.fields || [],
      roundAllow = doc.round_allow;
    const canApprove = !held && row.decisions.approve.available;
    const note = held
      ? globalThis.t.text("workbench.side-panel-computer.while-have-paused-taken-over-step-will-not")
      : !row.decisions.approve.available
        ? globalThis.say.text(row.decisions.approve.reason)
        : "";
    const choices =
      (row.decisions.reject.available ? btn("reject", globalThis.t.text("workbench.side-panel-computer.dont-allow"), "ghost") : "") +
      (canApprove ? btn("approve", globalThis.t.text("workbench.side-panel-computer.allow-once"), roundAllow ? "secondary" : "primary") : "") +
      (canApprove && roundAllow ? btn("approve-permanent", globalThis.t.text("workbench.side-panel-computer.allow-permanent"), "primary") : "");
    approval.innerHTML =
      '<h2 id="side-computer-approval-title" tabindex="-1">' +
      esc(globalThis.t.text("workbench.side-panel-computer.assistant-asks-confirm", { who: aiName(row.request.plugin_id) })) +
      "</h2><p>" +
      esc(reviewWordsText(doc.summary_text)) +
      "</p><dl>" +
      fields.map((f) => "<dt>" + esc(reviewWordsText(f.label_text)) + "</dt><dd>" + esc(reviewFieldText(f)) + "</dd>").join("") +
      "</dl>" +
      (note ? "<p>" + esc(note) + "</p>" : "") +
      '<div class="side-computer-approval-row">' +
      choices +
      "</div>";
    approval.hidden = false;
    if (!same) window.molisCraft?.ask(approval);
    for (const b of approval.querySelectorAll<HTMLButtonElement>("[data-computer-review]")) b.disabled = deciding.has(reviewing);
    if (same && focused)
      (
        approval.querySelector<HTMLButtonElement>('[data-computer-review="' + focused.dataset.computerReview + '"]') ||
        approval.querySelector("h2")!
      ).focus({ preventScroll: true });
    if (!visible()) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "computer" } }));
  };
  const btn = (action: string, label: string, variant: "ghost" | "secondary" | "primary") =>
    renderButton({ label, variant, attrs: { "data-computer-review": action } });
  const decide = async (decision: "approve" | "reject", opts?: { lifespan: "once" } | { remember: "permanent" }) => {
    const id = reviewing;
    if (!id || deciding.has(id)) return;
    deciding.add(id);
    for (const b of approval.querySelectorAll<HTMLButtonElement>("[data-computer-review]")) b.disabled = true;
    const body = { review_id: id, version: reviewVersion, decision, ...(opts || {}) };
    try {
      await molisWorkRequest(routePrefix + "/api/agent/reviews/decide", {
        body,
        fallback: globalThis.t.text("workbench.side-panel-computer.answer-was-not-sent"),
      });
      if (reviewing === id) {
        approval.hidden = true;
        approval.innerHTML = "";
        reviewing = null;
        reviewMode = null;
      }
      void readReviews(true);
    } catch (error) {
      sayError(error);
    } finally {
      deciding.delete(id);
      if (reviewing === id) for (const b of approval.querySelectorAll<HTMLButtonElement>("[data-computer-review]")) b.disabled = false;
    }
  };
  return { follow, decide };
}
