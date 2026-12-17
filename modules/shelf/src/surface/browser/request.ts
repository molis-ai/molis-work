import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { MATERIAL_PASTED_FIELD_HEADER, type UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { ShelfPage, Snapshot } from "./types.js";

const uiText = globalThis.t;

/** One POST to Shelf's routes (`path` follows the plugin's route): the answer, or an error that says why in the Host's words. */
export const post = <T = unknown>(page: ShelfPage, path: string, body: Record<string, unknown> = {}, pastedField?: string): Promise<T> =>
  molisWorkRequest<T>(page.api + path, { method: "POST", body, ...(pastedField ? { headers: { [MATERIAL_PASTED_FIELD_HEADER]: pastedField } } : {}), scope: page.lifetime, fallback: uiText.text("shelf.request.shelf-request-failed") });

/** One read of a route as JSON. */
export const read = <T>(page: ShelfPage, path: string, fallback: string, signal?: AbortSignal): Promise<T> =>
  molisWorkRequest<T>(page.api + path, { scope: page.lifetime, fallback, ...(signal ? { signal } : {}) });

/** One read of a file or route as text. */
export const readText = (page: ShelfPage, url: string, fallback: string): Promise<string> =>
  molisWorkRequest<string>(url, { as: "text", scope: page.lifetime, fallback });

/** The snapshot a failed job carries in its answer (Shelf keeps the failure as a row), or nothing. */
export const failureSnapshot = (error: unknown): Snapshot | undefined => {
  const body = (error as UiRequestFailure | null)?.body as { snapshot?: Snapshot } | null;
  return body && typeof body === "object" ? body.snapshot : undefined;
};

export const failureCode = (error: unknown): string => (error as UiRequestFailure | null)?.code ?? "";

/** Each rejected file has its own call and recovery. A clip batch stops at its first failure. */
export class BatchFailure {
  constructor(readonly done: number, readonly items: readonly { name?: string; error: unknown; retry?: () => void }[], readonly retryRemaining?: () => void) {}
}

export function showFailure(target: HTMLElement, failure: unknown) {
  if (isAbort(failure)) return;
  const fallback = uiText.text("shelf.request.shelf-request-failed");
  if (!(failure instanceof BatchFailure)) {
    molisWorkRequest.show(target, failure, fallback);
    return;
  }
  const { items, done, retryRemaining } = failure;
  target.textContent = items[0]?.name === undefined ? uiText.text("shelf.clips.done-added-the-rest-could", { done })
    : uiText.text("shelf.admit.done-added-count-could-not", { done, count: items.length });
  for (const { name, error, retry } of items) {
    const line = document.createElement("span");
    molisWorkRequest.show(line, error, fallback, { retry });
    if (name) line.prepend(name, " ");
    target.append(document.createElement("br"), line);
  }
  if (retryRemaining) {
    const retry = document.createElement("button");
    retry.className = "mw-btn mw-btn--link mw-btn--sm";
    retry.type = "button";
    retry.dataset.shelfRetryAdmit = "";
    retry.textContent = uiText.text("shelf.bar.try-the-ones-not-added");
    retry.addEventListener("click", retryRemaining, { once: true });
    target.append(" ", retry);
  }
}
