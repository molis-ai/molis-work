import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentReviewRow } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ComputerState, ComputerControlMode } from "@molis-ai/molis-work-contracts/services/computer";
import { surfaceReviews, type SurfaceReview } from "../reviews.js";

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
    lastWork: string | null = null,
    reviewRead = 0;
  let reviewing: string | null = null,
    reviewMode: string | null = null,
    reviewVersion: string | null = null;
  const follow = () => {
    const mode = state()?.control?.mode || "idle",
      work = state()?.control?.work_id || null;
    if (mode === "assistant" && (lastMode !== "assistant" || work !== lastWork) && !visible())
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "computer" } }));
    if (mode !== lastMode || work !== lastWork || !reviewRead) void readReviews();
    lastMode = mode;
    lastWork = work;
  };
  const readReviews = async () => {
    const read = ++reviewRead;
    let rows;
    try {
      // Only the round holding the computer, so another project's round never shows its card here.
      const holder = state()?.control?.work_id;
      const result = await molisWorkRequest<{ reviews: AgentReviewRow[] }>(
        routePrefix + "/api/agent/reviews?status=pending" + (holder ? "&run_session_id=" + encodeURIComponent(holder) : ""),
      );
      rows = surfaceReviews(result.reviews || [], "app");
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
        const tab = document.querySelector<HTMLElement>("[data-side-tab=computer][aria-selected=true]");
        (tab?.getClientRects().length ? tab : document.querySelector<HTMLElement>("[data-side-ear=computer]"))?.focus({
          preventScroll: true,
        });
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
    const choices = !canApprove
      ? row.decisions.reject.available
        ? btn("reject", globalThis.t.text("workbench.side-panel-computer.dont-allow"), "")
        : ""
      : roundAllow
        ? btn("approve-permanent", globalThis.t.text("workbench.side-panel-computer.allow-permanent"), "primary") +
          btn("approve", globalThis.t.text("workbench.side-panel-computer.allow-once"), "") +
          (row.decisions.reject.available ? btn("reject", globalThis.t.text("workbench.side-panel-computer.dont-allow"), "ghost") : "")
        : btn("approve", globalThis.t.text("workbench.side-panel-computer.allow-once"), "primary") +
          (row.decisions.reject.available ? btn("reject", globalThis.t.text("workbench.side-panel-computer.dont-allow"), "") : "");
    approval.innerHTML =
      '<h2 tabindex="-1">' +
      esc(globalThis.t.text("workbench.side-panel-computer.assistant-asks-confirm")) +
      "</h2><p>" +
      esc(doc.summary || "") +
      "</p><dl>" +
      fields.map((f) => "<dt>" + esc(f.label) + "</dt><dd>" + esc(f.value) + "</dd>").join("") +
      "</dl>" +
      (note ? "<p>" + esc(note) + "</p>" : "") +
      '<div class="side-computer-approval-row">' +
      choices +
      "</div>";
    approval.hidden = false;
    for (const b of approval.querySelectorAll<HTMLButtonElement>("[data-computer-review]")) b.disabled = deciding.has(reviewing);
    if (same && focused)
      (
        approval.querySelector<HTMLButtonElement>('[data-computer-review="' + focused.dataset.computerReview + '"]') ||
        approval.querySelector("h2")!
      ).focus({ preventScroll: true });
    if (!visible()) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "computer" } }));
  };
  const btn = (action: string, label: string, cls: string) =>
    '<button type="button" data-computer-review="' + action + '" class="' + (cls || "") + '">' + esc(label) + "</button>";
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
      void readReviews();
    } catch (error) {
      sayError(error);
    } finally {
      deciding.delete(id);
      if (reviewing === id) for (const b of approval.querySelectorAll<HTMLButtonElement>("[data-computer-review]")) b.disabled = false;
    }
  };
  return { follow, decide };
}
