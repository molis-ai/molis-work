import type { AgentReviewRemember } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { Review } from "./types.js";
import type { createSideKit } from "./side-kit.js";

type Decision = "approve" | "reject";
interface ReviewControl<T> {
  current(): boolean;
  /** `remember`: the person also keeps this allowed for good, as one of the ways the review offers (`decisions.keep`). `folder`: where they picked on the card. */
  decide(decision: Decision, version: string, more: { remember?: AgentReviewRemember; folder?: string }): Promise<T>;
  refresh(next: T): void;
  error(error: unknown): void;
  /** What a text says that the card only names, read from its owner now. */
  text?(reviewId: string, at: string): Promise<string>;
  permission?(trigger: HTMLElement, reviewId: string, version: string): void;
}
interface Options {
  kit: ReturnType<typeof createSideKit>;
  bindReviewCode: (root: HTMLElement) => void;
}

export function createReview({ kit, bindReviewCode }: Options) {
  const setReviewWord = (node: Element | null | undefined, words: string) => {
    if (!node || node.textContent === words) return;
    const text = node.firstChild;
    if (text?.nodeType === Node.TEXT_NODE && !text.nextSibling) (text as Text).data = words;
    else node.textContent = words;
  };
  const retitleReviewText = (card: HTMLElement) => {
    for (const node of card.querySelectorAll<HTMLElement>('[data-assistant-review-copy]')) setReviewWord(node, globalThis.say.text(JSON.parse(node.dataset.assistantReviewCopy!)));
    for (const figure of card.querySelectorAll<HTMLElement>('.assistant-code')) {
      const n = Number(figure.dataset.lines), copy = figure.querySelector<HTMLElement>('.assistant-code-copy');
      setReviewWord(figure.querySelector<HTMLElement>('.assistant-code-lines'), globalThis.t.text('workbench.assistant-code-grow.lines', { n }));
      setReviewWord(figure.querySelector<HTMLElement>('.assistant-code-more'), figure.hasAttribute('data-folded')
        ? globalThis.t.text('workbench.assistant-code-grow.show-all-n-n', { n }) : globalThis.t.text('workbench.assistant-code-grow.collapse'));
      setReviewWord(copy?.querySelector<HTMLElement>('[data-copy-face=idle]') || copy, globalThis.t.text('common.control.copy'));
      for (const state of ['done', 'failed']) {
        const face = copy?.querySelector<HTMLElement>('[data-copy-face=' + state + ']');
        if (face) { face.dataset.label = globalThis.t.text(state === "done" ? "workbench.assistant-conversation.copied" : "workbench.assistant-conversation.could-not-copy"); setReviewWord(face, face.dataset.label); }
      }
    }
  };
  const mountWorkReview = <T>(card: HTMLElement, initial: Review, control: ReviewControl<T>) => {
    let review = initial;
    let alive = true;
    const current = () => alive && card.isConnected && control.current();
    const row = () => card.querySelector<HTMLElement>(".assistant-card-actions")!, buttons = () => row().querySelectorAll<HTMLElement>("[data-assistant-decision]");
    const decide = async (decision: Decision, remember?: AgentReviewRemember) => {
      const at = row(), offered = buttons();
      if (!current() || at.ariaBusy === "true") return;
      at.ariaBusy = "true";
      offered.forEach((button) => { button.ariaDisabled = "true"; });
      try {
        const folder = decision === "approve" ? card.querySelector<HTMLSelectElement>("[data-assistant-folder]")?.value : undefined;
        const next = await control.decide(decision, review.version, { ...(remember ? { remember } : {}), ...(folder ? { folder } : {}) });
        if (current()) control.refresh(next);
      } catch (error) {
        if (!current()) return;
        at.removeAttribute("aria-busy");
        offered.forEach((button) => button.removeAttribute("aria-disabled"));
        control.error(error);
      }
    };
    const numbered = () => buttons().forEach((button, index) => button.setAttribute("aria-keyshortcuts", String(index + 1)));
    const answer = (button: HTMLElement) => { if (current() && button.ariaDisabled !== "true") void decide(button.dataset.assistantDecision as Decision, button.dataset.assistantRemember as AgentReviewRemember | undefined); };
    /** What was read stands there as long as the card does. One that could not be read says so, and is asked for again as it is opened again. */
    const readsOnOpening = (box: HTMLDetailsElement) => box.addEventListener("toggle", async () => {
      const place = box.querySelector<HTMLElement>(".agent-review-text__body")!;
      if (!box.open || !control.text || box.dataset.read !== undefined) return;
      box.dataset.read = "asked";
      place.textContent = globalThis.t.text("workbench.assistant-source.loading");
      try {
        place.textContent = await control.text(review.review_id, box.dataset.reviewReads!);
        // Said once that it is there; a long text is not read out whole.
        place.removeAttribute("role");
      } catch (error) {
        delete box.dataset.read;
        place.textContent = window.molisWorkRequest.text(error, globalThis.t.text("workbench.assistant-source.failed"));
      }
    });
    const paint = (next: Review) => {
      review = next;
      const decisions = JSON.stringify([review.decisions, review.permission_available]);
      const sameVersion = card.dataset.reviewVersion === review.version;
      if (card.dataset.painted && sameVersion && card.dataset.reviewDecisions === decisions) return;
      card.dataset.reviewDecisions = decisions; card.dataset.reviewVersion = review.version;
      if (card.dataset.painted && sameVersion) {
        const row = card.querySelector<HTMLElement>('.assistant-card-actions')!, active = row.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
        const focused = active?.dataset.assistantDecision, permissionFocused = active?.hasAttribute('data-assistant-permission-open');
        const updated = document.createElement('template'); updated.innerHTML = review.html;
        row.innerHTML = updated.content.querySelector<HTMLElement>('.assistant-card-actions')!.innerHTML;
        card.querySelector<HTMLElement>('.assistant-card-hint')!.replaceWith(updated.content.querySelector<HTMLElement>('.assistant-card-hint')!);
        numbered();
        if (row.ariaBusy === 'true') row.querySelectorAll<HTMLElement>('[data-assistant-decision]').forEach(button => { button.ariaDisabled = 'true'; });
        retitleReviewText(card);
        if (active) { let next = permissionFocused ? row.querySelector<HTMLElement>('[data-assistant-permission-open]') : focused ? row.querySelector<HTMLElement>('[data-assistant-decision="' + focused + '"]') : null; if (!next) { next = card.querySelector<HTMLElement>('.assistant-card-title')!; next.tabIndex = -1; } next.focus({ preventScroll: true }); }
        return;
      }
      card.dataset.painted = '1';
      card.innerHTML = review.html;
      card.querySelectorAll<HTMLElement>("[data-assistant-review-glyph]").forEach((node) => node.replaceWith(kit.glyph(node.dataset.assistantReviewGlyph!)));
      retitleReviewText(card);
      bindReviewCode(card);
      card.querySelectorAll<HTMLDetailsElement>("[data-review-reads]").forEach(readsOnOpening);
      numbered();
      row().addEventListener("click", event => {
        if (!event.isTrusted || !current()) return;
        const button = (event.target as Element).closest<HTMLElement>('[data-assistant-decision]');
        if (button) answer(button);
        const permission = (event.target as Element).closest<HTMLElement>('[data-assistant-permission-open]');
        if (permission) control.permission?.(permission, review.review_id, review.version);
      });
    };
    // As on a page's own cards: 1 to 9 answer the card the person is in, in the order its buttons stand.
    card.tabIndex = -1;
    card.addEventListener("keydown", event => {
      if (!event.isTrusted || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || !/^[1-9]$/u.test(event.key) || (event.target as Element).matches("input, textarea, select, [contenteditable]")) return;
      const button = buttons()[Number(event.key) - 1];
      if (!button) return;
      event.preventDefault();
      answer(button);
    });
    paint(initial);
    return { update: paint, destroy() { alive = false; } };
  };

  return { mountWorkReview, setReviewWord };
}
