import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiConfirmOptions } from "@molis-ai/molis-work-contracts/platform/ui";

export interface PageDialogHooks {
  /** A text field's starting value; given only for a prompt. */
  initial?: string;
  maxLength?: number;
  /** The dialog closes with no answer once this aborts. */
  signal?: AbortSignal;
  /** Called once the dialog is open with a way to close it unanswered; returns what to release when it closes. */
  hold?: (dismiss: () => void) => (() => void) | void;
  /** Whether this submission counts; host confirmations take only a real click while visible. */
  accepts?: (event: SubmitEvent, trustedClick: boolean) => boolean;
}

/** The design system's alert dialog, inside the page: true or the typed text when accepted, null when cancelled or dismissed. */
export function openPageDialog(options: UiConfirmOptions, hooks: PageDialogHooks = {}): Promise<string | boolean | null> {
  const { initial, signal, hold, accepts } = hooks;
  if (signal?.aborted) {
    return Promise.resolve(null);
  }
  return new Promise(resolve => {
    const focus = document.activeElement;
    const dialog = document.createElement("dialog");
    const form = document.createElement("form");
    form.className = "mw-form mw-dialog__shell";
    dialog.append(form);
    const header = document.createElement("header");
    dialog.className = "mw-dialog mw-dialog--alert";
    dialog.dataset.pageDialog = initial === undefined ? "confirm" : "prompt";
    if (options.tone === "danger") {
      dialog.dataset.tone = "danger";
    }
    header.className = "mw-form__header";
    const title = document.createElement("h2");
    title.id = "page-dialog-" + crypto.randomUUID();
    title.textContent = options.title;
    dialog.setAttribute("aria-labelledby", title.id);
    header.append(title);
    const body = document.createElement("div");
    const footer = document.createElement("footer");
    body.className = "mw-form__body";
    footer.className = "mw-form__footer";
    const inputEl = initial === undefined ? null : document.createElement("input");
    if (options.body) {
      const copy = document.createElement("p");
      copy.textContent = options.body;
      body.append(copy);
    }
    if (inputEl) {
      inputEl.className = "mw-input";
      if (hooks.maxLength !== undefined) inputEl.maxLength = hooks.maxLength;
      inputEl.value = initial ?? "";
      inputEl.setAttribute("aria-labelledby", title.id);
      body.append(inputEl);
    }
    if (!options.body && !inputEl) {
      body.hidden = true;
    }
    const cancel = document.createElement("button");
    const accept = document.createElement("button");
    cancel.type = "button";
    cancel.className = "mw-btn mw-btn--ghost";
    cancel.textContent = options.cancelLabel || uiText.text("common.control.cancel");
    accept.type = "submit";
    accept.className = options.tone === "danger" ? "mw-btn mw-btn--danger" : "mw-btn mw-btn--primary";
    accept.textContent = options.confirmLabel || uiText.text("common.control.confirm");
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
    footer.append(cancel, accept);
    form.append(header, body, footer);
    document.body.append(dialog);
    dialog.showModal();
    if (inputEl) {
      inputEl.focus();
      inputEl.select();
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
export async function pagePrompt(options: UiConfirmOptions & { maxLength?: number }, initial = "", signal?: AbortSignal): Promise<string | null> {
  const answer = await openPageDialog(options, { initial, signal, maxLength: options.maxLength });
  return typeof answer === "string" ? answer : null;
}
