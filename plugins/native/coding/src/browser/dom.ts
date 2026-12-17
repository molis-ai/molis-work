import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";
import { isAbort, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
/** A new element with the given text (none: empty) and class. */
export function el<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, text = "", className = ""): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

/** Keep the page's context (what was kept, what may be stale) beside the request's own words and controls. */
export function showFailure(target: Element, error: unknown, context?: string, steps?: UiFailureSteps): void {
  if (isAbort(error)) return;
  molisWorkRequest.show(target, error, uiText.text("coding.error.request"), steps);
  if (context) target.prepend(context, " ");
}

/** A part the page's markup always has under a node; a missing one is a bug in the page, so it throws. */
export const part = requiredQuery(selector => "missing part: " + selector);
