import { escapeHtml as esc, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";
import { part, type CogniaPage } from "./page.js";

const uiText = globalThis.t;

/** The page's one dialog, drawn for a step: a title, what is in it, and its buttons. The focus goes to the step's own choice. */
export function draw(page: CogniaPage, input: { title: string; note?: string; body: string; foot: string; wide?: boolean }): void {
  const { dialog } = page;
  dialog.classList.toggle("is-wide", input.wide === true);
  dialog.innerHTML = `<form class="mw-form" method="dialog" data-cognia-dialog-form><header class="mw-form__header"><div><h2 id="cognia-dialog-title">${esc(input.title)}</h2>${input.note ? `<p>${esc(input.note)}</p>` : ""}</div></header>`
    + `<div class="mw-form__body" data-cognia-dialog-content>${input.body}</div><p class="cognia-dialog-error" role="alert" data-cognia-error hidden></p><footer class="mw-form__footer">${input.foot}</footer></form>`;
  if (!dialog.open) dialog.showModal();
  (dialog.querySelector<HTMLElement>("[autofocus]") ?? dialog).focus();
}
export const cancelButton = (label = uiText.text("cognia.dialog.cancel")): string => renderButton({ label, variant: "ghost", attrs: { "data-cognia-action": "close" } });

/** A failure in the dialog as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
export function dialogFailure(page: CogniaPage, error: unknown, steps?: UiFailureSteps): void {
  if (!page.host.scope.alive) return;
  const el = part(page.dialog, "[data-cognia-error]");
  el.hidden = false;
  molisWorkRequest.show(el, error, undefined, steps);
}
