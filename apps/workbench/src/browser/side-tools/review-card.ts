import { escapeHtml as esc, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readReviewNotice, type AgentReviewReceipt, type AgentToolReviewField } from "@molis-ai/molis-work-contracts/services/agent-host";
import { aiName, reviewFieldText, reviewWordsText, type SurfaceReview } from "./reviews.js";

/** One answer the person can give: what the tool's own click handler reads back, and the words on it. */
export interface ReviewAnswer {
  readonly action: string;
  readonly label: string;
}

/** What a side tool adds to the one approval card all of them show. */
export interface ReviewCardTool {
  readonly tab: "browser" | "computer";
  readonly approval: HTMLElement;
  readonly routePrefix: string;
  /** The attribute the tool's click handler reads an answer from. */
  readonly answerAttribute: `data-${string}`;
  visible(): boolean;
  /** Why nothing can be approved while the person holds the tool; empty while they do not. */
  held(): string;
  /** The reviews this tool shows, oldest first. `again`: ask the Host instead of using what was last read. */
  read(again: boolean): Promise<readonly SurfaceReview[]>;
  /** A field the tool says elsewhere. */
  omits?(field: AgentToolReviewField): boolean;
  /** Approving for longer than this once, when this step may offer it. */
  lasting(row: SurfaceReview): ReviewAnswer | null;
  /** Look again every two seconds while a card with an answer to give is in view: whoever waits on it can go without a word. */
  readonly watches?: boolean;
  drawn?(row: SurfaceReview, summary: string): void;
  fail(error: unknown, fallback?: string, saved?: string): void;
}

/** The answers every card has; a tool names its own lasting one. */
export const REFUSE = "reject", APPROVE_ONCE = "approve-once";
const WATCH_MS = 2000;

function cardHtml(tool: ReviewCardTool, row: SurfaceReview, held: string, summary: string): string {
  const { approve, reject } = row.decisions;
  const note = held || (approve.available ? "" : globalThis.say.text(approve.reason));
  const lasting = note ? null : tool.lasting(row);
  const button = ({ action, label }: ReviewAnswer, variant: "ghost" | "secondary" | "primary") =>
    renderButton({ label, variant, size: "sm", attrs: { [tool.answerAttribute]: action } });
  const answers = [
    reject.available ? button({ action: REFUSE, label: globalThis.t.text("workbench.side-panel-review.dont-allow") }, "ghost") : "",
    note ? "" : button({ action: APPROVE_ONCE, label: globalThis.t.text("workbench.side-panel-review.allow-once") }, lasting ? "secondary" : "primary"),
    lasting ? button(lasting, "primary") : "",
  ];
  const facts = (row.request.document.fields || []).filter((field) => !tool.omits?.(field))
    .map((field) => `<dt>${esc(reviewWordsText(field.label_text))}</dt><dd>${esc(reviewFieldText(field))}</dd>`);
  const title = `side-${tool.tab}-approval-title`;
  return `<h2 id="${title}" tabindex="-1">${esc(globalThis.t.text("workbench.side-panel-review.asks-confirm", { who: aiName(row.request.plugin_id) }))}</h2>`
    + `<div class="side-review-copy" role="group" aria-labelledby="${title}" tabindex="0">${note ? `<p class="side-review-note">${esc(note)}</p>` : ""}<p>${esc(summary)}</p><dl>${facts.join("")}</dl></div>`
    + `<div class="side-review-answers">${answers.join("")}</div>`
    // How long the lasting answer holds, and where it is taken back: said before it is given, as on every other approval card.
    + (lasting ? `<p class="side-review-note">${esc(globalThis.t.text("workbench.side-panel-review.take-back", { place: globalThis.t.text("workbench.settings-sections.permissions-and-allowances") }))}</p>` : "");
}

/**
 * The approval card of a side tool: whose AI asks, what it would do, and the answers the Host's row allows. It shows one review at a time and
 * only sends the person's answer; the review queue decides (C-02, C-08). A read that fails keeps the card that is there.
 */
export function bindReviewCard(tool: ReviewCardTool) {
  const { approval, tab, routePrefix } = tool;
  const deciding = new Set<string>();
  const retryKeys = new Map<string, string>();
  let shown: SurfaceReview | null = null, drawnAs = "", reads = 0, reading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const idOf = (row: SurfaceReview | null) => row?.request.review_id ?? null;
  const copy = () => approval.querySelector<HTMLElement>(".side-review-copy");
  const paintBusy = () => {
    const busy = shown && deciding.has(shown.request.review_id) ? "true" : null;
    // Not `disabled`: the pressed button keeps the focus while its answer is on the way.
    for (const answer of approval.querySelectorAll(`[${tool.answerAttribute}]`)) answer.ariaDisabled = busy;
  };
  const focusTab = () => {
    if (tool.visible()) document.querySelector<HTMLElement>(`[data-side-block=${tab}] [data-side-switch]`)?.focus({ preventScroll: true });
  };
  const watch = () => {
    clearTimeout(timer);
    if (!tool.watches || reading || !tool.visible() || !shown) return;
    if (shown.decisions.approve.available || shown.decisions.reject.available) timer = setTimeout(() => void refresh(true, true), WATCH_MS);
  };
  const draw = (row: SurfaceReview | null) => {
    const focused = approval.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    if (!row) {
      if (focused) focusTab();
      approval.hidden = true;
      approval.innerHTML = "";
      shown = null;
      retryKeys.clear();
      return;
    }
    const prevPrefix = shown ? `${shown.request.review_id}\u001f${shown.request.reference.version}\u001f` : null;
    const nextPrefix = `${row.request.review_id}\u001f${row.request.reference.version}\u001f`;
    if (prevPrefix && prevPrefix !== nextPrefix) {
      for (const existing of retryKeys.keys()) if (existing.startsWith(prevPrefix)) retryKeys.delete(existing);
    }
    const held = tool.held(), as = JSON.stringify([held, row.decisions, row.request.reference.version]);
    const same = idOf(shown) === idOf(row);
    shown = row;
    if (same && drawnAs === as) return;
    drawnAs = as;
    if (!same && focused) focusTab();
    const scroll = same && (!held || focused) ? copy()?.scrollTop ?? 0 : 0, pressed = focused?.getAttribute(tool.answerAttribute);
    const summary = reviewWordsText(row.request.document.summary_text);
    approval.dataset.agentReviewItem = row.request.review_id;
    approval.innerHTML = cardHtml(tool, row, held, summary);
    approval.hidden = false;
    if (!same) window.molisCraft?.ask(approval);
    paintBusy();
    if (scroll) copy()!.scrollTop = scroll;
    if (same && focused) {
      const text = copy(), next = pressed ? approval.querySelector<HTMLElement>(`[${tool.answerAttribute}="${pressed}"]`) : text;
      (next?.getClientRects().length ? next : text?.getClientRects().length ? text : approval.querySelector("h2")!).focus({ preventScroll: true });
    }
    if (!tool.visible()) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab, roomy: true } }));
    tool.drawn?.(row, summary);
  };
  /** `again`: after an answer, or while a card is in view, when nothing has said that something changed. */
  const refresh = async (again = false, onlyInView = false) => {
    const read = ++reads;
    clearTimeout(timer);
    reading = true;
    const rows = await tool.read(again).catch(() => undefined);
    if (read !== reads) return;
    reading = false;
    if (rows && (!onlyInView || tool.visible())) draw(rows[0] ?? null);
    watch();
  };
  /** A site grant is a separate write. Its confirmation still matters if the subsequent decision fails. */
  const decide = async (decision: "approve" | "reject", how: { lifespan: "once" } | { remember: "permanent" } | Record<string, never> = {}, before?: { save(): Promise<string | undefined>; fallback: string }) => {
    const id = idOf(shown), version = shown?.request.reference.version;
    if (!id || deciding.has(id)) return;
    if (decision === "approve" && tool.held()) {
      if (shown) draw(shown);
      return;
    }
    deciding.add(id);
    paintBusy();
    const fallback = globalThis.t.text("workbench.side-panel-review.answer-not-sent");
    const howKey = "lifespan" in how && how.lifespan ? `lifespan:${how.lifespan}` : "remember" in how && how.remember ? `remember:${how.remember}` : "";
    const slot = `${id}\u001f${version ?? ""}\u001f${decision}\u001f${howKey}`;
    let saved: string | undefined;
    let sentKey = false;
    try {
      saved = await before?.save();
      if (before && saved === undefined) {
        tool.fail(undefined, before.fallback);
        void refresh(true);
        return;
      }
      const held = decision === "approve" ? tool.held() : "";
      if (held) {
        if (saved) tool.fail(undefined, held, saved);
        if (shown) draw(shown);
        return;
      }
      const key = retryKeys.get(slot) ?? globalThis.crypto?.randomUUID?.();
      if (key) {
        retryKeys.set(slot, key);
        sentKey = true;
      }
      const answer = await molisWorkRequest<{ receipt: AgentReviewReceipt }>(`${routePrefix}/api/agent/reviews/decide`, {
        body: { review_id: id, version, decision, ...how },
        ...(key ? { key } : {}),
        fallback,
      });
      retryKeys.delete(slot);
      const receipt = answer?.receipt;
      if (receipt?.review_id !== id || receipt.status !== (decision === "approve" ? "approved" : "rejected")) {
        tool.fail(undefined, fallback, saved);
        void refresh(true);
        return;
      }
      // A decision can be recorded without delivery or without the requested lasting permission.
      const notices = [receipt.decision_save_error, receipt.delivery_error, receipt.effect_uncertain, receipt.effect_error, receipt.remember_error]
        .flatMap(notice => notice ? [readReviewNotice(notice, text => globalThis.say.text(text))] : []);
      if (notices.length) tool.fail(undefined, [...new Set(notices)].join(" "), saved);
      if (idOf(shown) === id) draw(null);
      void refresh(true);
    } catch (error) {
      if (sentKey && (error as { recovery?: unknown } | null)?.recovery !== "check_result") retryKeys.delete(slot);
      tool.fail(error, before && !saved ? before.fallback : fallback, saved);
    } finally {
      deciding.delete(id);
      if (idOf(shown) === id) paintBusy();
    }
  };
  document.addEventListener("molis-work:attention", () => void refresh());
  return {
    refresh,
    decide,
    watch,
    /** The person took the tool or gave it back: the card in view says what that changes. */
    redraw: () => { if (shown) draw(shown); },
    get everRead() { return reads > 0; },
  };
}
