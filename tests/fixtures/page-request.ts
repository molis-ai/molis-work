import { UI_HOST_CLIENT_CODES, type UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { createUiFailureView, createUiRequest } from "@molis-ai/molis-work-ui-host";

type RequestPorts = Parameters<typeof createUiRequest>[0];

/**
 * The page's request helper as a page has it (`molisWorkRequest`): the request call with the shared failure view (`text`, `show`,
 * `toast`) on it. `createElement` makes the view's controls in the test's document; it defaults to the global one.
 */
export function pageRequest(ports: RequestPorts, createElement: (tag: string) => unknown = tag => globalThis.document.createElement(tag)): UiRequest {
  const call = createUiRequest(ports, UI_HOST_CLIENT_CODES);
  const view = createUiFailureView({ createElement: createElement as never, copy: async () => {}, readText: ports.readText,
    setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>) });
  return Object.assign(call, { text: view.text, show: view.show, toast: view.toast });
}

/**
 * The failure view's `show` for a test whose fake page has no real elements: the words `createUiFailureView` would put in the target, a
 * page's own `Error` in its words and anything else in the fallback (the view's controls, such as the diagnostic ID, are left out).
 */
export function showFailureWords(target: { textContent: string | null }, failure: unknown, fallback?: string): void {
  const own = failure as { name?: unknown; message?: unknown } | null | undefined;
  if (own?.name === "AbortError") { target.textContent = ""; return; }
  target.textContent = own?.name === "Error" && typeof own.message === "string" && own.message ? own.message : fallback ?? "";
}
