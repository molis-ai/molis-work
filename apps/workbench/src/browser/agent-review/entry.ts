import type { UiPageReviewQuery } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentReviewReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { FRAMED_AREA_STEADY_MS } from "../plugin-frame/card-cover.js";
import type { FrameScope } from "../plugin-frame/types.js";
import { deckAnswers } from "./answers.js";
import type { ReviewDecision } from "./decisions.js";
import { all, cardId, deckRun, reviewDecks, write } from "./deck.js";
import { reviewMemory } from "./memory.js";
import { redrawList } from "./redraw.js";
import { type ReviewControl, type ReviewListReply, type ReviewRecoveryReply, reviewRequests } from "./requests.js";

export interface AgentReviewHost {
  mountPluginClient(root: HTMLElement): FrameScope | null;
  route(path: string): string;
  headers(): Record<string, string>;
  /** Where the page sends a decision its own way, one at a time. Without it the Host's route takes them, a round's together. */
  decide?(input: ReviewDecision, signal: AbortSignal): Promise<{ receipt: AgentReviewReceipt }>;
  permission?(trigger: HTMLElement, id: string, version: string): Promise<boolean>;
  confirm(message: string): Promise<boolean>;
  /** A press on a card is the answer here, with no second word asked: one on a card that has just come under the pointer, as another went, is not taken. */
  readonly pressAnswers?: true;
  onDecision(result: { receipt: AgentReviewReceipt | null; error: string | null }): void;
}
type Refs = readonly { readonly run_id: string }[];
/** `runSession` lists every run of one runtime session; `limit` keeps open items plus that much settled history; 0 keeps the open ones alone and offers no older. */
type Query = Pick<UiPageReviewQuery, "runSession" | "handing" | "limit">;
export type ShowReviews = (container: HTMLElement, refs: Refs, session: string | null, workspace: string | null, query: Query, control: { lifetime: FrameScope; signal: AbortSignal }) => Promise<void>;

/** One mounted list, as its handlers use it. */
export interface ReviewList {
  readonly container: HTMLElement;
  /** The showing under way now: whether the page still shows it (`alive`), and whether it still lists the same (`current`). */
  showing(): { readonly control: ReviewControl; alive(): boolean; current(): boolean };
  refresh(): Promise<void>;
}
interface Mounted { readonly lifetime: FrameScope; key: string; ticket: number; more: number; control: ReviewControl; again(): Promise<void>;
  /** The cards the last redraw put in another place, or put in for the first time beside others. */
  slid: { readonly at: number; readonly ids: ReadonlySet<string> } }

const RECOVERY = "[data-agent-review-inspect],[data-review-said],[data-review-recheck],[data-review-confirm-not],[data-review-acknowledge],[data-review-undo-not]";
const ROW = "[data-agent-review-item]";
const SUMMARY = "[data-deck-summary]";
const rowOf = (node: Element) => node.closest<HTMLElement>(ROW)!;
const summaryId = (deck: HTMLElement) => `deck-summary\u001f${deckRun(deck)}`;
const placeId = (node: HTMLElement): string | null => {
  if (node.hasAttribute("data-agent-review-item")) return cardId(node);
  const deck = node.closest<HTMLElement>("[data-agent-review-deck]");
  return deck ? summaryId(deck) : null;
};
const placesOf = (root: HTMLElement) => new Map(
  all(root, `${ROW},${SUMMARY}`)
    .filter(node => node.getClientRects().length)
    .flatMap(node => { const id = placeId(node); return id ? [[id, node.getBoundingClientRect().top] as const] : []; }),
);
const feedbackOf = (row: HTMLElement) => row.querySelector<HTMLTextAreaElement>("[data-agent-review-feedback]");
/** The line under a card that says what went wrong there; one per place, `mark` its attribute. */
const errorLine = (place: HTMLElement, mark: string, className = "") => {
  let line = place.querySelector<HTMLElement>(`[${mark}]`);
  if (!line) { line = document.createElement("p"); line.setAttribute(mark, ""); line.setAttribute("role", "alert"); if (className) line.className = className; place.append(line); }
  return line;
};

/** Host-owned review actions. Plugins receive a rendering hook, never a decision capability. */
export function agentReviews(host: AgentReviewHost): ShowReviews {
  const mounts = new WeakMap<HTMLElement, Mounted>(), busy = new Set<string>(), reasons = new Map<string, string>();
  const memory = reviewMemory(host.route), requests = reviewRequests(host, memory), decks = reviewDecks(memory, busy);
  const isCurrent = (state: Mounted, control: ReviewControl) => state.lifetime.alive && control.lifetime.alive && control.lifetime.visible && !control.signal.aborted
    && state.control.lifetime === control.lifetime && state.control.signal === control.signal;
  const syncActions = (row: HTMLElement) => {
    if (row.hasAttribute("data-deck-card")) return;
    const locked = busy.has(cardId(row)), input = feedbackOf(row), written = Boolean(input?.value.trim());
    for (const button of all<HTMLButtonElement>(row, "[data-agent-review-approve],[data-agent-review-reject],[data-agent-review-inspect]")) {
      button.disabled = locked || written && button.hasAttribute("data-agent-review-approve");
    }
    const reject = row.querySelector("[data-agent-review-reject]");
    if (reject) write(reject, written ? t.text("workbench.agent-review.reject-feedback") : reject.hasAttribute("data-agent-review-fix") ? t.text("workbench.agent-review.checks-fix-first") : t.text("workbench.agent-review.reject"));
    if (input) input.disabled = locked;
  };

  /** Looks into an operation whose outcome is unknown, or says how it went. */
  const recover = async (button: HTMLButtonElement, list: ReviewList) => {
    const row = rowOf(button), review_id = cardId(row), holder = row.querySelector<HTMLElement>("[data-review-recovery]")!;
    if (busy.has(review_id)) return;
    const { control, alive, current } = list.showing(), on = (name: string) => button.hasAttribute("data-review-" + name);
    const mutating = Boolean(button.dataset.reviewSaid || on("undo-not") || on("confirm-not") || on("acknowledge"));
    const tell = (body: object) => requests.ask<ReviewRecoveryReply>("/api/agent/reviews/recovery", control, { review_id, ...body });
    busy.add(review_id); button.disabled = true;
    try {
      if (mutating && (!await host.confirm(button.textContent + "\n" + row.textContent) || !alive())) return;
      let reply: ReviewRecoveryReply;
      if (button.hasAttribute("data-agent-review-inspect")) reply = await requests.ask("/api/agent/reviews/recovery?review_id=" + encodeURIComponent(review_id), control);
      else if (button.dataset.reviewSaid) reply = await tell({ action: button.dataset.reviewSaid });
      else if (on("undo-not")) reply = await tell({ action: "undo" });
      else {
        const reason = row.querySelector<HTMLTextAreaElement>("[data-review-recovery-reason]")?.value ?? "";
        reply = await tell({ action: on("confirm-not") ? "not-happened" : on("acknowledge") ? "acknowledge" : "refresh", ...(reason.trim() ? { reason } : {}),
          revision: row.querySelector<HTMLElement>("[data-review-recovery-view]")?.dataset.reviewRevision });
      }
      if (!current() || !list.container.contains(row)) return;
      if (on("undo-not") || on("acknowledge") || !reply.view.receipt.effect_uncertain) {
        reasons.delete(review_id);
        host.onDecision({ receipt: reply.view.receipt, error: null });
        if (current()) await list.refresh();
        return;
      }
      holder.innerHTML = reply.html;
      const input = holder.querySelector<HTMLTextAreaElement>("[data-review-recovery-reason]"), reason = reasons.get(review_id);
      if (input && reason !== undefined) input.value = reason;
    } catch (error) {
      if (current() && list.container.contains(row)) molisWorkRequest.show(errorLine(holder, "data-review-recovery-error"), error);
    } finally { busy.delete(review_id); if (control.lifetime.alive) button.disabled = false; }
  };
  /**
   * 「改回谨慎」 on a record the efficient workspace tier answered: the Host turns the record's space back to cautious, and the
   * redrawn list no longer offers it; the outcome stays with the record until the list changes again.
   */
  const turnTierOff = async (button: HTMLButtonElement, list: ReviewList) => {
    const row = rowOf(button), review_id = cardId(row);
    if (busy.has(review_id)) return;
    const { control, current } = list.showing();
    busy.add(review_id); button.disabled = true;
    try {
      await requests.ask("/api/agent/reviews/workspace-tier", control, { review_id });
      if (!current()) return;
      await list.refresh();
      const footer = all(list.container, "[data-agent-review-item]").find(item => cardId(item) === review_id)?.querySelector(".agent-review-settled");
      if (!footer) return;
      const done = document.createElement("p");
      done.className = "agent-review-rule"; done.tabIndex = -1; done.setAttribute("role", "status"); done.textContent = t.text("workbench.authorization.command-tier-off");
      footer.append(done); done.focus({ preventScroll: true });
    } catch (error) {
      if (current() && list.container.contains(row)) molisWorkRequest.show(errorLine(row, "data-review-error", "agent-review-error"), error);
    } finally { busy.delete(review_id); if (control.lifetime.alive && button.isConnected) button.disabled = false; }
  };

  /** Yes or no on a card that stands by itself, outside a round's deck. */
  const decide = async (button: HTMLElement, list: ReviewList) => {
    const { agentReviewApprove, agentReviewReject, agentReviewNote } = button.dataset, review_id = (agentReviewApprove || agentReviewReject)!;
    if (busy.has(review_id)) return;
    const row = rowOf(button), note = feedbackOf(row)?.value.trim() || agentReviewReject && agentReviewNote || "";
    if (agentReviewApprove && note) return;
    busy.add(review_id); syncActions(row);
    const { control, alive, current } = list.showing();
    const remember = Boolean(agentReviewApprove && row.querySelector<HTMLInputElement>("[data-agent-review-remember]")?.checked);
    let sent = false, outcome: { receipt: AgentReviewReceipt | null; error: string | null } | null = null;
    try {
      // What the person confirmed is sent even if the list has come to hold other runs meanwhile, as when a sub-task starts.
      if (!await host.confirm(button.textContent + "\n" + row.textContent) || !alive()) return;
      sent = true;
      const receipt = await requests.decide({ review_id, version: row.dataset.agentReviewVersion!, decision: agentReviewApprove ? "approve" : "reject",
        ...(note ? { note } : {}), ...(remember ? { remember: "permanent" } : {}) }, control);
      outcome = { receipt, error: null };
      if (!receipt.delivery_error) memory.saveNote(review_id, "");
    } catch (error) {
      if (sent) outcome = { receipt: null, error: (error as Error).message };
      if (current()) molisWorkRequest.show(errorLine(row, "data-review-error", "agent-review-error"), error);
    } finally {
      busy.delete(review_id);
      if (current()) { syncActions(row); if (outcome) host.onDecision(outcome); }
      if (list.showing().current()) void list.refresh();
    }
  };

  const mount = (root: HTMLElement, lifetime: FrameScope, control: ReviewControl): Mounted => {
    const state: Mounted = { lifetime, key: "", ticket: 0, more: 0, control, again: async () => {}, slid: { at: 0, ids: new Set() } };
    const list: ReviewList = { container: root, refresh: () => state.again(), showing() {
      const { control, key } = state, alive = () => isCurrent(state, control);
      return { control, alive, current: () => alive() && key === state.key };
    } };
    const answers = deckAnswers({ host, memory, requests, decks, busy }, list), ime = createImeGuard();
    const deckOf = (node: Element) => { const deck = node.closest<HTMLElement>("[data-agent-review-deck]"); return deck && root.contains(deck) ? deck : null; };
    lifetime.own(() => { state.ticket++; if (mounts.get(root) === state) mounts.delete(root); });
    lifetime.listen(root, "change", event => {
      const folder = event.target as HTMLSelectElement;
      if (folder.matches("[data-deck-folder]")) memory.saveFolder(cardId(rowOf(folder)), folder.value);
    });
    lifetime.listen(root, "input", event => {
      const input = event.target as HTMLTextAreaElement;
      if (input.matches("[data-review-recovery-reason]")) { reasons.set(cardId(rowOf(input)), input.value); return; }
      if (!input.matches("[data-agent-review-feedback]")) return;
      const row = rowOf(input), id = cardId(row), deck = row.hasAttribute("data-deck-card") ? deckOf(row) : null;
      memory.saveNote(id, input.value);
      if (!deck) { syncActions(row); return; }
      // Typing is already an answer. Turning the page must never send a previous approval.
      memory.saveChoice(id, input.value.trim() ? { version: row.dataset.agentReviewVersion!, choice: "note" } : null);
      decks.returned.delete(id); decks.status.delete(deckRun(deck)); decks.hydrate(deck);
    });
    lifetime.listen(root, "compositionstart", () => ime.start());
    lifetime.listen(root, "compositionend", event => ime.ended(event.timeStamp));
    lifetime.listen(root, "focusout", () => ime.reset());
    lifetime.listen(root, "keydown", event => {
      // Nothing reacts while an input method is composing, nor to a key no person pressed.
      if (ime.isActive(event as KeyboardEvent) || !event.isTrusted || !state.control.lifetime.visible) return;
      const deck = deckOf(event.target as Element);
      if (deck) answers.key(event as KeyboardEvent, deck);
    });
    lifetime.listen(root, "click", event => {
      const pressed = event.target as Element, at = <T extends HTMLElement = HTMLButtonElement>(selector: string) => pressed.closest<T>(selector);
      if (at("[data-review-more]")) { state.more += 50; void state.again(); return; }
      if (!event.isTrusted || !state.control.lifetime.visible) return;
      const deck = deckOf(pressed);
      const card = pressed.closest<HTMLElement>(ROW) ?? deck?.querySelector<HTMLElement>(`${ROW}:not([hidden])`) ?? null;
      const slid = card
        ? state.slid.ids.has(cardId(card))
        : deck !== null && (state.slid.ids.has(summaryId(deck)) || all(deck, ROW).some(item => state.slid.ids.has(cardId(item))));
      if (host.pressAnswers && (event as MouseEvent).detail && slid && event.timeStamp - state.slid.at < FRAMED_AREA_STEADY_MS) return;
      const permission = at("[data-agent-review-permission]");
      if (permission && host.permission) {
        const row = rowOf(permission);
        void host.permission(permission, cardId(row), row.dataset.agentReviewVersion!).then(changed => { if (changed && list.showing().current()) void state.again(); });
        return;
      }
      const recovery = at(RECOVERY), tier = at("[data-agent-review-tier-off]"), answer = at("[data-agent-review-approve],[data-agent-review-reject]");
      if (deck) answers.click(pressed, deck);
      else if (recovery) void recover(recovery, list);
      else if (tier) void turnTierOff(tier, list);
      else if (answer) void decide(answer, list);
    });
    return state;
  };

  const show: ShowReviews = async (root, refs, session, workspace, query, { lifetime, signal }) => {
    if (!lifetime.visible || signal.aborted) return;
    let state = mounts.get(root);
    if (!state) {
      const mounted = host.mountPluginClient(root);
      if (!mounted) return;
      state = mount(root, mounted, { lifetime, signal, mounted });
      mounts.set(root, state);
    }
    const shown = state, control: ReviewControl = { lifetime, signal, mounted: shown.lifetime }, ticket = ++shown.ticket;
    const key = JSON.stringify([refs, session, workspace, query.runSession || null, query.handing || null]);
    shown.control = control; shown.again = () => show(root, refs, session, workspace, query, control);
    if (shown.key !== key) { root.replaceChildren(); delete root.dataset.reviewHtml; shown.key = key; shown.more = 0; }
    if (!refs.length && !session && !workspace && !query.runSession && !query.handing) { root.hidden = true; return; }
    const stands = () => isCurrent(shown, control) && ticket === shown.ticket;
    try {
      const asked = new URLSearchParams();
      if (session) asked.set("session_id", session);
      if (workspace) asked.set("workspace_id", workspace);
      for (const { run_id } of refs) asked.append("run_id", run_id);
      if (query.runSession) asked.set("run_session_id", query.runSession);
      if (query.handing) asked.set("handing", "1");
      if (query.limit !== undefined) asked.set("limit", String(query.limit + shown.more));
      const reply = await requests.ask<ReviewListReply>("/api/agent/reviews?" + asked, control);
      if (!stands()) return;
      root.hidden = reply.reviews.length === 0;
      root.querySelector("[data-review-load-error]")?.remove();
      const drawn = root.dataset.reviewHtml, stood = placesOf(root);
      if (drawn !== reply.html) redrawList(root, reply.html, memory, decks.hydrate);
      root.dataset.reviewHtml = reply.html;
      all(root, "[data-agent-review-item]").forEach(syncActions);
      all(root, "[data-agent-review-deck]").forEach(decks.hydrate);
      offerOlder(root, query.limit === 0 ? 0 : reply.omitted);
      const ids = drawn === reply.html || !stood.size ? [] : [...placesOf(root)].filter(([id, top]) => stood.get(id) !== top).map(([id]) => id);
      if (ids.length) shown.slid = { at: performance.now(), ids: new Set(ids) };
    } catch (error) {
      if (!stands()) return;
      root.hidden = false;
      const line = errorLine(root, "data-review-load-error");
      if (root.firstElementChild !== line) root.prepend(line);
      molisWorkRequest.show(line, error); line.prepend(t.text("workbench.agent-review.refresh-failed"));
    }
  };
  return show;
}

/** Older settled history is one click away rather than resent on every refresh. */
function offerOlder(root: HTMLElement, omitted: number) {
  let more = root.querySelector<HTMLButtonElement>(":scope > [data-review-more]");
  if (!(omitted > 0)) { more?.remove(); return; }
  if (!more) { more = document.createElement("button"); more.type = "button"; more.className = "mw-btn mw-btn--ghost"; more.dataset.reviewMore = ""; }
  // As with every word here (`write`): what is there already is left alone.
  if (more !== root.lastElementChild) root.append(more);
  write(more, t.text("workbench.agent-review.older", { count: omitted }));
}
