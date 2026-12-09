import { declaredUnsaved, editedInputs } from "@molis-ai/molis-work-design-system/unsaved-inputs";
import type { AccountTransition, TransitionPurpose } from "./account-transition.js";
import { pageConfirm } from "./page-dialog.js";

/** Normalized result of `transition.prepare(purpose)` so `true` (unkept text) is never dropped alongside `'late'`. */
export interface PrepareOutcome {
  readonly late: boolean;
  readonly unkept: boolean;
}

export function prepareOutcome(result: boolean | "late"): PrepareOutcome {
  return { late: result === "late", unkept: result === "late" || result === true };
}

export interface UnsavedLeaveState {
  readonly late: boolean;
  readonly unkept: boolean;
  readonly editedInputs: boolean;
  readonly declaredUnsaved: boolean;
  readonly drafts: boolean;
  readonly tasks: boolean;
  readonly hasAny: boolean;
}

export interface ConfirmUnsavedLeaveOptions {
  readonly transition?: Pick<AccountTransition, "prepare" | "hasDrafts">;
  readonly purpose: TransitionPurpose;
  readonly doc?: Document;
  readonly signal?: AbortSignal;
  /** When false (for example a hidden tab following a language change), returns false instead of opening a dialog. */
  readonly ask?: boolean;
  readonly includeBrowserDrafts?: boolean;
  readonly includeBackgroundTasks?: boolean;
  readonly isTopWindow?: boolean;
  readonly beforeAsk?: () => void;
  readonly afterAsk?: (confirmed: boolean) => void;
  readonly prompt: (state: UnsavedLeaveState) => Parameters<typeof pageConfirm>[0];
  readonly confirm?: typeof pageConfirm;
}

/**
 * Shared pre-leave draft flush and unsaved-text detection for both account transitions (`switch` / `logout`) and
 * same-account language reloads (`reload`). Guarantees that a view reporting `edited: true`, a deadline timeout
 * (`'late'`), typed shell inputs (`editedInputs`), declared unsaved state (`declaredUnsaved`), and (on account leave)
 * browser-only drafts or running background tasks are never silently discarded (ui-01, Decision 102, ASR-04).
 */
export async function collectUnsavedLeave(options: Pick<
  ConfirmUnsavedLeaveOptions,
  "transition" | "purpose" | "doc" | "signal" | "includeBrowserDrafts" | "includeBackgroundTasks" | "isTopWindow"
>): Promise<UnsavedLeaveState> {
  const doc = options.doc ?? document;
  const prepared = options.transition
    ? prepareOutcome(await options.transition.prepare(options.purpose))
    : { late: false, unkept: false };
  options.signal?.throwIfAborted();
  const hasEditedInputs = editedInputs(doc);
  const hasDeclaredUnsaved = declaredUnsaved(doc);
  const topWindow = options.isTopWindow ?? (typeof window === "undefined" || window.parent === window);
  // Late already means a save is still running; hasDrafts would wait on that same unsettled write, so the late question stands in.
  const drafts = Boolean(options.includeBrowserDrafts && !prepared.late && options.transition && topWindow)
    && await options.transition!.hasDrafts();
  options.signal?.throwIfAborted();
  const tasks = Boolean(options.includeBackgroundTasks)
    && [...doc.querySelectorAll("[data-background-tasks-count]")].some(node => Number(node.textContent) > 0);
  const hasAny = prepared.unkept || hasEditedInputs || hasDeclaredUnsaved || drafts || tasks;
  return {
    late: prepared.late,
    unkept: prepared.unkept,
    editedInputs: hasEditedInputs,
    declaredUnsaved: hasDeclaredUnsaved,
    drafts,
    tasks,
    hasAny,
  };
}

/** Runs `collectUnsavedLeave` and asks the person once when anything would be lost on leaving. */
export async function confirmUnsavedLeave(options: ConfirmUnsavedLeaveOptions): Promise<boolean> {
  const state = await collectUnsavedLeave(options);
  if (!state.hasAny) return true;
  if (options.ask === false) return false;
  options.beforeAsk?.();
  const confirm = options.confirm ?? pageConfirm;
  const confirmed = await confirm(options.prompt(state), options.signal);
  options.afterAsk?.(confirmed);
  return confirmed;
}
