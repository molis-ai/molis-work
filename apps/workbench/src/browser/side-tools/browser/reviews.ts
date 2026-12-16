import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentReviewRow } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { BrowserPageState, BrowserControlMode } from "@molis-ai/molis-work-contracts/services/browser";
import { surfaceReviews, type SurfaceReview } from "../reviews.js";
import { browserButton } from "./chrome.js";
import { setSite } from "./sites.js";

interface BrowserReviews {
  routePrefix: string;
  approval: HTMLElement;
  tool(name: string): HTMLButtonElement | null;
  visible(): boolean;
  current(): BrowserPageState | null;
  say(text: string, urgent?: boolean): void;
  fail(error: unknown): void;
}

export function bindBrowserReviews({ routePrefix, approval, tool, visible, current, say, fail }: BrowserReviews) {
  let lastMode: BrowserControlMode = "person",
    lastWork: string | null = null,
    reviewRead = 0;
  let reviewing: string | null = null,
    reviewMode: string | null = null,
    reviewRow: SurfaceReview | null = null;
  const deciding = new Set<string>();
  // When the Assistant starts using this project's page, the panel opens on it (once per piece of work), without focus.
  const follow = (state: BrowserPageState) => {
    const mode = state.control?.mode || "person",
      work = state.control?.work_id || null;
    if (mode === "assistant" && (lastMode !== "assistant" || work !== lastWork) && !visible())
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "browser" } }));
    const changed = mode !== lastMode || work !== lastWork;
    lastMode = mode;
    lastWork = work;
    // A step may already be waiting (the panel was reloaded, or the person took the page over): look once per change.
    if (changed && reviewRow) renderApproval(reviewRow);
    if (changed || !reviewRead) void readReviews();
  };
  const isSiteField = (field: { key?: string }) => Boolean(field && field.key === "site");
  const isWarningField = (field: { key?: string }) => Boolean(field && field.key === "warning");
  // The waiter can disappear without settling the review or changing browser control. Recheck only
  // while offering a choice. Schedule from the last answer so a slow read is never overtaken by a tick.
  let reviewTimer: ReturnType<typeof setTimeout> | undefined,
    readingReviews = false;
  const watchReview = () => {
    clearTimeout(reviewTimer);
    if (!readingReviews && visible() && reviewRow && (reviewRow.decisions.approve.available || reviewRow.decisions.reject.available))
      reviewTimer = setTimeout(() => readReviews(true), 2000);
  };
  const readReviews = async (visibleOnly = false) => {
    const read = ++reviewRead;
    clearTimeout(reviewTimer);
    readingReviews = true;
    let rows;
    try {
      const result = await molisWorkRequest<{ reviews: AgentReviewRow[] }>(routePrefix + "/api/agent/reviews?status=pending");
      rows = surfaceReviews(result.reviews || [], "site");
    } catch {
      /* Keep the visible card when a read fails. */
    }
    if (read !== reviewRead) return;
    readingReviews = false;
    if (rows && (!visibleOnly || visible())) renderApproval(rows[0] || null);
    watchReview();
  };
  const focusBrowserTab = () => {
    const tab = document.querySelector<HTMLElement>("[data-side-tab=browser][aria-selected=true]");
    const target = tab?.getClientRects().length ? tab : document.querySelector<HTMLElement>("[data-side-ear=browser]");
    if (visible() && target?.getClientRects().length) target.focus({ preventScroll: true });
  };
  const paintApprovalBusy = () => {
    const busy = reviewing && deciding.has(reviewing) ? "true" : null;
    for (const choice of approval.querySelectorAll("[data-browser-action]")) choice.ariaDisabled = busy;
  };
  document.addEventListener("molis-work:attention", () => void readReviews());
  const renderApproval = (row: SurfaceReview | null) => {
    const state = current();
    reviewRow = row;
    const focused = approval.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    if (!row) {
      if (focused) focusBrowserTab();
      approval.hidden = true;
      approval.innerHTML = "";
      reviewing = null;
      reviewMode = null;
      return;
    }
    const held = state?.control?.mode === "taken-over";
    const mode = JSON.stringify([held, row.decisions, row.request.reference.version]);
    const same = reviewing === row.request.review_id;
    if (same && reviewMode === mode) return;
    if (!same && focused) focusBrowserTab();
    const scroll = same && (!held || focused) ? approval.querySelector<HTMLElement>(".side-browser-approval-copy")!.scrollTop : 0;
    reviewing = row.request.review_id;
    reviewMode = mode;
    approval.dataset.reviewVersion = row.request.reference.version;
    const doc = row.request.document,
      fields = doc.fields || [],
      site = fields.find(isSiteField)?.value || state?.origin || "";
    // Uploads always ask; a blank page is no site to remember.
    const upload = fields.some(isWarningField),
      remember = !upload && /^https?:\/\//.test(site);
    // While the person holds the page the step cannot run; after the handback the Assistant looks again first.
    const note = held
      ? '<p class="side-browser-approval-note">' +
        esc(globalThis.t.text("workbench.side-panel-browser.while-hold-page-step-wont-run-after-hand")) +
        "</p>"
      : !row.decisions.approve.available
        ? '<p class="side-browser-approval-note">' + esc(globalThis.say.text(row.decisions.approve.reason)) + "</p>"
        : "";
    const details = fields
      .filter((field) => !isSiteField(field))
      .map((field) => "<dt>" + esc(field.label) + "</dt><dd>" + esc(field.value) + "</dd>")
      .join("");
    const choices =
      held || !row.decisions.approve.available
        ? ""
        : remember
          ? browserButton("approve-site", globalThis.t.text("workbench.side-panel-browser.dont-ask-again-site"), "primary") +
            browserButton("approve-once", globalThis.t.text("workbench.side-panel-browser.allow-once"), "secondary")
          : browserButton("approve-once", globalThis.t.text("workbench.side-panel-browser.allow-once"), "primary");
    approval.innerHTML =
      '<h2 id="side-browser-approval-title" tabindex="-1">' +
      esc(globalThis.t.text("workbench.side-panel-browser.assistant-asks-confirm")) +
      "</h2>" +
      '<div class="side-browser-approval-copy" role="group" aria-labelledby="side-browser-approval-title" tabindex="0">' +
      note +
      "<p>" +
      esc(doc.summary || globalThis.t.text("workbench.side-panel-browser.assistant-wants-act-page")) +
      "</p><dl>" +
      details +
      "</dl></div>" +
      '<div class="side-browser-actions-row">' +
      choices +
      (row.decisions.reject.available
        ? browserButton("reject", globalThis.t.text("workbench.side-panel-browser.dont-allow"), "ghost")
        : "") +
      "</div>";
    approval.dataset.site = site;
    approval.hidden = false;
    paintApprovalBusy();
    const copy = approval.querySelector<HTMLElement>(".side-browser-approval-copy")!;
    copy.scrollTop = scroll;
    if (same && focused) {
      const next = focused.dataset.browserAction ? tool(focused.dataset.browserAction) : copy;
      const fallback = copy.getClientRects().length ? copy : approval.querySelector("h2")!;
      (next?.getClientRects().length ? next : fallback).focus({ preventScroll: true });
    }
    if (!visible()) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "browser" } }));
    say(globalThis.t.text("workbench.side-panel-browser.assistant-asks-confirm-what", { what: doc.summary || "" }), true);
  };
  const decide = async (decision: "approve" | "reject", site?: string) => {
    const id = reviewing;
    if (!id || deciding.has(id)) return;
    const version = approval.dataset.reviewVersion;
    deciding.add(id);
    paintApprovalBusy();
    try {
      // W2-18-BROWSER-GRANT-01: the site is saved first; a refused save throws here, so the step is not approved.
      if (site) await setSite(site, "allow");
      const body = { review_id: id, version, decision, ...(decision === "approve" && !site ? { lifespan: "once" } : {}) };
      await molisWorkRequest(routePrefix + "/api/agent/reviews/decide", {
        body,
        fallback: globalThis.t.text("workbench.side-panel-browser.answer-was-not-sent"),
      });
      if (reviewing === id) renderApproval(null);
      void readReviews();
    } catch (error) {
      fail(error);
    } finally {
      deciding.delete(id);
      if (reviewing === id) paintApprovalBusy();
    }
  };
  return { follow, watchReview, decide };
}
