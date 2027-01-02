import type { UiConfirmOptions, UiPageDialogs } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openPageDialog } from "../page-dialog.js";
import type { FrameScope, Translate } from "./types.js";

function normalizeConfirmInput(input: unknown): UiConfirmOptions | null {
  if (typeof input === "string") {
    return { title: input };
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  if (typeof record.title !== "string") {
    return null;
  }
  const body = typeof record.body === "string" && record.body.trim() ? record.body : undefined;
  const confirmLabel = typeof record.confirmLabel === "string" && record.confirmLabel.trim() ? record.confirmLabel.trim() : undefined;
  const cancelLabel = typeof record.cancelLabel === "string" && record.cancelLabel.trim() ? record.cancelLabel.trim() : undefined;
  const tone = record.tone === "danger" ? "danger" : "default";
  return { title: record.title, body, confirmLabel, cancelLabel, tone };
}

/** Ordinary dialogs stay inside the page. Host confirmations additionally require a real submission while visible. */
export function pageDialogs(scope: FrameScope, _L: Translate, trusted = false, prompt?: { multiline: boolean }): UiPageDialogs {
  let pending: Promise<unknown> = Promise.resolve();
  const show = (input: string | UiConfirmOptions, initial?: string): Promise<string | boolean | null> => {
    const options = normalizeConfirmInput(input);
    if (!options) {
      return Promise.resolve(null);
    }
    const result = pending.then(() => {
      if (!scope.alive || trusted && !scope.visible) {
        return null;
      }
      return openPageDialog(options, {
        initial, outermost: trusted, multiline: prompt?.multiline,
        hold: dismiss => {
          const dispose = scope.own(dismiss);
          const visibility = trusted ? scope.whenVisible(() => dismiss) : undefined;
          return () => {
            dispose();
            visibility?.();
          };
        },
        accepts: (event, trustedClick) => !trusted || trustedClick && event.isTrusted && scope.visible,
      });
    });
    pending = result.catch(() => undefined);
    return result;
  };
  return {
    confirm: async message => await show(message) === true,
    prompt: async (message, initial = "") => {
      const value = await show(message, initial);
      return typeof value === "string" ? value : null;
    },
  };
}

/** What a plugin page gives the shared box: its own `<dialog>` with a form, and the button that confirms. */
type ConfirmBox = (dialog: HTMLDialogElement, ok: HTMLElement, run?: () => Promise<unknown>) => Promise<boolean>;

/**
 * The one confirmation box of the plugin pages (VUX-29). The page fills its text and names the confirming button; with `run`, the
 * request goes out while the box stays open: the button is busy and a second press is swallowed, Esc and the cancel button wait
 * (they would only pretend to cancel what is on its way), a refusal is said inside the box and leaves it open for another try
 * or a cancel, and only success closes it. Without `run` it is a plain yes/no. Resolves true only after a confirmed (and, with
 * `run`, successful) press; closing the frame answers false.
 */
export function pageConfirmBox(scope: FrameScope): ConfirmBox {
  return (dialog, ok, run) => new Promise<boolean>(resolve => {
    const form = dialog.querySelector("form");
    if (dialog.open || !scope.alive || !form) { resolve(false); return; }
    const accepted = ok.getAttribute("value") ?? "ok", ending = new AbortController(), { signal } = ending;
    const bad = form.querySelector<HTMLElement>(".mw-field__error") ?? form.insertBefore(Object.assign(document.createElement("div"),
      { className: "mw-field__error", role: "alert" }), ok.parentElement === form ? ok : ok.parentElement);
    bad.hidden = true;
    let busy = false;
    const release = scope.own(() => resolve(false));
    const working = (on: boolean) => {
      busy = on; ok.toggleAttribute("data-loading", on); form.setAttribute("aria-busy", String(on));
      if (on) ok.insertAdjacentHTML("afterbegin", '<span class="mw-spinner" aria-hidden="true"></span>'); else ok.querySelector(".mw-spinner")?.remove();
    };
    dialog.returnValue = "cancel";
    dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); }, { signal });
    // The answer first: releasing the frame's hold on this box would answer false.
    dialog.addEventListener("close", () => { resolve(dialog.returnValue === accepted); ending.abort(); release(); working(false); }, { signal });
    // Every way of pressing a button of the form passes here: a click, Enter, Space.
    form.addEventListener("submit", async event => {
      if (busy) { event.preventDefault(); return; }
      if (!run || event.submitter !== ok) return;
      event.preventDefault(); bad.hidden = true; working(true);
      try { await run(); if (scope.alive) dialog.close(accepted); }
      catch (error) {
        if (signal.aborted) return;
        molisWorkRequest.show(bad, error, uiText.text("common.confirm-box.action-failed"));
        bad.hidden = false; ok.focus();
      } finally { if (!signal.aborted) working(false); }
    }, { signal });
    dialog.showModal();
  });
}
