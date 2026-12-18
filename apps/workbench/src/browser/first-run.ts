/**
 * The personal space's first card (src/project-home.ts draws it while the first run has not ended). Its ways on are links; 「以后再说」
 * is the one thing that puts it away, kept in the Home's first-run state. `changed` draws the page again without it, and what the bar held
 * back meanwhile is there again (`data-first-run-after`: 「所有项目」 leads back to this page until then).
 *
 * Wired into the single-slot NUX queue (decision 63 ③ / UXP-09): while active it claims the single `[data-mw-help-tip]` slot
 * (`priority="100"`, server-managed durability), and dismissing it suppresses same-session chaining of lower-priority tips.
 */
const ENDED = "molis-work:first-run-ended";
/** A split pane copies the page as it was first drawn, so a card put away earlier is taken off the copy too. */
let ended = false;

interface OnDemandHelpQueue {
  syncTips?: () => void;
  dismissTip?: (tip: HTMLElement, options?: { persist?: boolean; notify?: boolean }) => void;
}

const helpQueue = () => (globalThis as { molisOnDemandHelp?: OnDemandHelpQueue }).molisOnDemandHelp;

export function bindFirstRun(root: HTMLElement, changed: () => void): () => void {
  const card = root.querySelector<HTMLElement>("[data-first-run]");
  if (!card) return () => {};
  if (ended) {
    card.remove();
    return () => {};
  }
  helpQueue()?.syncTips?.();
  const later = card.querySelector<HTMLButtonElement>("[data-first-run-later]")!, problem = card.querySelector<HTMLElement>("[data-first-run-error]")!;
  later.addEventListener("click", () => void window.molisBusy!(later, async () => {
    problem.hidden = true;
    try {
      await molisWorkRequest("/api/onboarding/dismiss", { body: { kind: "first_run" } });
      ended = true;
      helpQueue()?.dismissTip?.(card, { persist: false, notify: false });
      for (const held of document.querySelectorAll<HTMLElement>("[data-first-run-after]")) held.hidden = false;
      document.dispatchEvent(new CustomEvent(ENDED));
    } catch (error) {
      molisWorkRequest.show(problem, error);
      problem.hidden = false;
    }
  }));
  const away = () => {
    const held = card.contains(document.activeElement);
    card.remove();
    changed();
    if (held) root.querySelector<HTMLElement>("[data-jot-text]")?.focus({ preventScroll: true });
  };
  document.addEventListener(ENDED, away, { once: true });
  return () => document.removeEventListener(ENDED, away);
}
