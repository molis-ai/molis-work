import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { codeOf, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { RiskPage } from "./views.js";

export const failureWords = (page: RiskPage, error: unknown, fallback: string) => {
  return page.host.readRefusal(statusOf(error) ?? 0, codeOf(error)) || fallback;
};
const lostReply = (error: unknown) => statusOf(error) === 0 && codeOf(error) === UI_HOST_CLIENT_CODES.outcomeUnknown;

/** A modal makes the rest of the frame inert, including its usual recovery button. */
export function showDialogFailure(page: RiskPage, dialog: HTMLDialogElement): void {
  const failure = page.state.popFailure;
  if (!failure) return;
  const alert = document.createElement("div");
  alert.dataset.rkProblem = "";
  alert.setAttribute("role", "alert");
  const actions = dialog.querySelector(".rk-actions, [data-rk-found]");
  if (actions) actions.before(alert);
  else dialog.append(alert);
  if ("message" in failure) alert.textContent = failure.message;
  else if (lostReply(failure.error) && failure.steps?.check_result) {
    // Checking here preserves the fields. The generic reload instruction would discard them.
    molisWorkRequest.show(alert, { recovery: "check_result" }, globalThis.t.text("risk.error.verify"), failure.steps);
  }
  else molisWorkRequest.show(alert, failure.error, failureWords(page, failure.error, globalThis.t.text("risk.error.failed")), failure.steps);
  alert.scrollIntoView({ block: "nearest" });
}
