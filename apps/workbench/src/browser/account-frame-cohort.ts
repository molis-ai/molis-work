import { accountTransition } from './account-transition.js';
import { prepareOutcome } from './unsaved-leave.js';
import { declaredUnsaved, editedInputs, watchTypedInputs } from '@molis-ai/molis-work-design-system/unsaved-inputs';
import type { AccountPreparation, accountCohort } from './account-cohort.js';

/** Trusted same-origin carrier documents save through their parent; opaque plugin documents never receive this bridge. */
export function accountFrameCohort(prepare: (signal: AbortSignal, intent: AccountPreparation['intent']) => Promise<boolean>): ReturnType<typeof accountCohort> | null {
  const frame = window.frameElement;
  if (window.parent === window || !frame || window.parent.location.origin !== location.origin) return null;
  const transition = accountTransition();
  watchTypedInputs();
  let detach: (() => void) | undefined, unwatch: (() => void) | undefined, closed = false, controller = new AbortController();
  // The carrier joins the top window's preparation as soon as it loads, signed in or not: saving its views' drafts before a reload
  // needs no account. Everything about an account stays in flush('switch' | 'logout'), which runs only when the top window prepares an
  // account change; the top window's own `connect` (its server binding) still waits for a signed-in account.
  const join = async () => {
    // An arriving carrier is still inert; it joins only after the parent's account preparation ends.
    while (!closed && (!window.parent.molisWorkAccountTransition || window.parent.molisWorkAccountTransition.preparing)) await new Promise(resolve => setTimeout(resolve, 50));
    if (closed || detach) return;
    const attach = () => window.parent.molisWorkAccountTransition!.page(frame as HTMLElement, async purpose => {
      // The window loads again in the same account (a language change): this carrier saves its views' drafts and tells the top
      // window what typed text it would lose; the top window asks once, and nothing here speaks of an account.
      if (purpose === 'reload') return prepareOutcome(await transition.prepare('reload')).unkept || editedInputs(document) || declaredUnsaved(document);
      if (!await prepare(controller.signal, purpose)) throw new Error(globalThis.t.text('workbench.personal-account.cancelled'));
    }, () => { closed = true; unwatch?.(); controller.abort(); return transition.invalidate(); }, () => { controller.abort(); controller = new AbortController(); transition.resume(); });
    detach = attach();
    // A nested carrier or plugin mounting/unmounting changes the top window's preparation too.
    unwatch = transition.changed(() => { if (!closed) { detach?.(); detach = attach(); } });
  };
  void join();
  return {
    pageId: '', revision: 0, registerStatus() {}, async connect() {}, observe() {}, async cancel() {},
    async begin() { throw new Error(globalThis.t.text('workbench.personal-account.main-window')); },
    close() { closed = true; unwatch?.(); controller.abort(); detach?.(); },
  };
}
