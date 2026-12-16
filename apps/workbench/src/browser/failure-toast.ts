import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";

/** The workbench and standalone settings pages mount the same toast under different attributes. */
export function toastFailure(error: unknown, fallback = globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again"), steps?: UiFailureSteps): void {
  const target = document.querySelector<HTMLElement>("[data-toast], [data-settings-toast]");
  if (target) molisWorkRequest.toast(target, error, fallback, { steps });
}
