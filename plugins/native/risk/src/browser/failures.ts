import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { codeOf, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { RiskPage } from "./views.js";

export const failureWords = (page: RiskPage, error: unknown, fallback: string) => {
  const status = statusOf(error), code = codeOf(error);
  return page.host.readRefusal(status ?? 0, code) || (status === 0 ? globalThis.t.text("risk.error.no-answer") : fallback);
};
// invokeAction uses POST even for queries. Only a lost read can be repeated without checking for a write.
export function readFailure(error: unknown): unknown {
  return statusOf(error) === 0 && codeOf(error) === UI_HOST_CLIENT_CODES.outcomeUnknown ? { recovery: "retry" } : error;
}
