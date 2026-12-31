import { declaredUnsaved, editedInputs } from "@molis-ai/molis-work-design-system/unsaved-inputs";
import type { UiConfirmOptions } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AccountTransition, TransitionPurpose } from "./account-transition.js";
import { outerWindow } from "./outer-window.js";

export interface PageDialogHooks {
  /** A pending save can continue while this dialog is open. Waiting returns false, cancelling returns null. */
  waitLabel?: string;
  /** A text field's starting value; given only for a prompt. */
  initial?: string;
  /** What is edited may hold line breaks: a text area instead of one line, which would drop them. */
  multiline?: boolean;
  maxLength?: number;
  /** The dialog closes with no answer once this aborts. */
  signal?: AbortSignal;
  /** Called once the dialog is open with a way to close it unanswered; returns what to release when it closes. */
  hold?: (dismiss: () => void) => (() => void) | void;
  /** Asked in the workbench's own window, over everything drawn there: host confirmations, which a side view would open under a toast it cannot see. `hold` closes it when that page goes. */
  outermost?: boolean;
  /** Whether this submission counts; host confirmations take only a real click while visible. */
  accepts?: (event: SubmitEvent, trustedClick: boolean) => boolean;
  /** Something to say under the field, once it is known; `leave` goes on elsewhere: what was written in the field by then is the answer, as a field in the page keeps it. */
  note?: (leave: () => void) => Promise<HTMLElement | undefined>;
}

/** The design system's alert dialog, inside the page: true or the typed text when accepted, null when cancelled or dismissed. */
export function openPageDialog(options: UiConfirmOptions, hooks: PageDialogHooks = {}): Promise<string | boolean | null> {
  const { initial, signal, hold, accepts, outermost } = hooks;
  if (signal?.aborted) {
    return Promise.resolve(null);
  }
  return new Promise(resolve => {
    const focus = document.activeElement, page = outermost ? outerWindow().page : document;
    const dialog = page.createElement("dialog");
    const form = page.createElement("form");
    form.className = "mw-form mw-dialog__shell";
    dialog.append(form);
    const header = page.createElement("header");
    dialog.className = "mw-dialog mw-dialog--alert";
    dialog.dataset.pageDialog = initial === undefined ? "confirm" : "prompt";
    if (options.tone === "danger") {
      dialog.dataset.tone = "danger";
    }
    header.className = "mw-form__header";
    const title = page.createElement("h2");
    title.id = "page-dialog-" + crypto.randomUUID();
    title.textContent = options.title;
    dialog.setAttribute("aria-labelledby", title.id);
    header.append(title);
    const body = page.createElement("div");
    const footer = page.createElement("footer");
    body.className = "mw-form__body";
    footer.className = "mw-form__footer";
    const inputEl = initial === undefined ? null : page.createElement(hooks.multiline ? "textarea" : "input");
    if (options.body) {
      const copy = page.createElement("p");
      copy.textContent = options.body;
      body.append(copy);
    }
    if (inputEl) {
      inputEl.className = hooks.multiline ? "mw-textarea" : "mw-input";
      if (hooks.maxLength !== undefined) inputEl.maxLength = hooks.maxLength;
      inputEl.value = initial ?? "";
      inputEl.setAttribute("aria-labelledby", title.id);
      body.append(inputEl);
      void hooks.note?.(() => finish(inputEl.value === (initial ?? "") ? null : inputEl.value)).then(note => { if (note && !finished) body.append(note); }, () => undefined);
    }
    if (!options.body && !inputEl) {
      body.hidden = true;
    }
    const cancel = page.createElement("button");
    const accept = page.createElement("button");
    cancel.type = "button";
    cancel.className = "mw-btn mw-btn--ghost";
    // A page or frame installs its own language after the dialog module can load.
    cancel.textContent = options.cancelLabel || globalThis.t.text("common.control.cancel");
    accept.type = "submit";
    accept.className = options.tone === "danger" ? "mw-btn mw-btn--danger" : "mw-btn mw-btn--primary";
    accept.textContent = options.confirmLabel || globalThis.t.text("common.control.confirm");
    let finished = false;
    let release: (() => void) | void;
    const dismiss = () => finish(null);
    const finish = (value: string | boolean | null) => {
      if (finished) {
        return;
      }
      finished = true;
      dialog.close();
      dialog.remove();
      signal?.removeEventListener("abort", dismiss);
      release?.();
      if (focus instanceof HTMLElement && focus.isConnected) {
        focus.focus();
      }
      resolve(value);
    };
    cancel.addEventListener("click", dismiss);
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      dismiss();
    });
    dialog.addEventListener("keydown", event => {
      if (inputEl && (event.isComposing || event.keyCode === 229)) return;
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        form.requestSubmit(accept);
      }
    });
    let trustedClick = false;
    accept.addEventListener("click", event => {
      trustedClick = event.isTrusted;
    });
    form.addEventListener("submit", event => {
      event.preventDefault();
      const accepted = !accepts || accepts(event, trustedClick);
      trustedClick = false;
      if (accepted) {
        finish(inputEl ? inputEl.value : true);
      }
    });
    footer.append(cancel);
    if (hooks.waitLabel) {
      const wait = page.createElement("button");
      wait.type = "button";
      wait.className = "mw-btn mw-btn--secondary";
      wait.textContent = hooks.waitLabel;
      wait.addEventListener("click", () => finish(false));
      footer.append(wait);
    }
    footer.append(accept);
    form.append(header, body, footer);
    page.body.append(dialog);
    dialog.showModal();
    if (inputEl) {
      inputEl.focus();
      if (!hooks.multiline) inputEl.select();
    } else {
      cancel.focus();
    }
    signal?.addEventListener("abort", dismiss, { once: true });
    release = hold?.(dismiss);
  });
}

/** Asks inside the page; false when cancelled, dismissed or once `signal` aborts. */
export async function pageConfirm(options: UiConfirmOptions, signal?: AbortSignal): Promise<boolean> {
  return await openPageDialog(options, { signal }) === true;
}

/** Asks for one line inside the page: the text as typed, or null when cancelled, dismissed or once `signal` aborts. */
export async function pagePrompt(options: UiConfirmOptions & { maxLength?: number; note?: PageDialogHooks["note"] }, initial = "", signal?: AbortSignal): Promise<string | null> {
  const answer = await openPageDialog(options, { initial, signal, maxLength: options.maxLength, ...(options.note ? { note: options.note } : {}) });
  return typeof answer === "string" ? answer : null;
}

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

/**
 * How long a preparation waits for drafts to be saved: the one deadline for handed saves (`molis-work:draft-flush` waitUntil) and for
 * views that do not answer, set by the top document only (a nested carrier is one of its pages). Past it the preparation ends as
 * `'late'`: the language switch, the account switch and sign-out each ask the person once before going on without that text
 * (user decision 102, 2026-12-04); results that come later are ignored. Leaving the account (`invalidate`) waits for its browser copies
 * to be deleted no longer than the same deadline.
 */
const DRAFT_SAVE_DEADLINE_MS = 10000;
/** `work`, or `'late'` once the deadline passes first; only the top document waits with a deadline. */
export async function byDeadline<T>(work: Promise<T>): Promise<T | "late"> {
  if (window.parent !== window) return await work;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">(resolve => { deadline = setTimeout(() => resolve("late"), DRAFT_SAVE_DEADLINE_MS); });
  try { return await Promise.race([work, late]); }
  finally { clearTimeout(deadline); }
}

/** Desktop polls only while a quit is pending. Each attempt owns one flush and can be resumed by a cancelled native prompt. */
export function desktopQuit(confirm = openPageDialog) {
  type State = "waiting" | "ask" | "stay" | "ready" | "confirmed";
  let active: { state: State; finish(): void } | undefined;
  return (action: "start" | "status" | "resume", ownsHost: boolean): State => {
    if (action === "resume") {
      active?.finish();
      active = undefined;
      return "stay";
    }
    if (active || action === "status") return active?.state ?? "stay";
    const transition = globalThis.molisWorkAccountTransition;
    if (transition?.preparing) return "stay";
    const focus = document.activeElement;
    const controller = new AbortController();
    const attempt = active = {
      state: "waiting" as State,
      finish() {
        controller.abort();
        if (transition?.quitting) transition.resume();
        if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
      },
    };
    const current = () => active === attempt && (!transition || transition.quitting);
    const ask = (slow: boolean, signal: AbortSignal) => {
      attempt.state = "ask";
      return confirm({
        title: slow ? globalThis.t.text("workbench.quit.waiting") : globalThis.t.text("workbench.quit.unsaved"),
        ...(ownsHost ? { body: globalThis.t.text("workbench.quit.also-stop") } : {}),
        confirmLabel: globalThis.t.text("workbench.quit.anyway"),
        cancelLabel: globalThis.t.text("workbench.native-tray.quit-confirm-cancel"),
        tone: "danger",
      }, { signal, ...(slow ? { waitLabel: globalThis.t.text("workbench.quit.wait") } : {}) });
    };
    // The native window can also show a standalone page without an account transition.
    const saving = (async () => {
      if (!transition) await globalThis.molisWorkRequest?.waitForWrites();
      return collectUnsavedLeave({ purpose: "quit", transition, signal: controller.signal });
    })();
    const decide = async (): Promise<State> => {
      for (;;) {
        const outcome = await byDeadline(saving);
        if (!current()) return "stay";
        if (outcome !== "late") {
          if (!outcome.hasAny) return "ready";
          return await ask(false, controller.signal) ? "confirmed" : "stay";
        }
        // A slow save can finish with the dialog still open. Close it as soon as the result arrives.
        const dialog = new AbortController();
        const close = () => dialog.abort();
        controller.signal.addEventListener("abort", close, { once: true });
        try {
          const choice = await Promise.race([saving, ask(true, dialog.signal)]);
          if (choice === true) return "confirmed";
          if (choice === null) return "stay";
          if (choice === false) attempt.state = "waiting";
        } finally {
          controller.signal.removeEventListener("abort", close);
          close();
        }
        if (!current()) return "stay";
      }
    };
    void decide().then(outcome => {
      attempt.state = current() ? outcome : "stay";
    }, () => {
      attempt.state = "stay";
      if (!current()) return;
      const toast = document.querySelector<HTMLElement>("[data-toast], .toast");
      if (toast) globalThis.molisWorkRequest.toast(toast, null, globalThis.t.text("workbench.quit.failed"));
    });
    return attempt.state;
  };
}
