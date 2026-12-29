import type { TestContext } from "node:test";
import { UI_HOST_CLIENT_CODES, type UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { createUiFailureView, createUiRequest, type UiViewDocument } from "@molis-ai/molis-work-ui-host";

type RequestPorts = Parameters<typeof createUiRequest>[0];

/** Let the test act while a particular page request is waiting, even if other requests finish first. */
export function holdPageRequest(t: TestContext) {
  const started = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  t.after(() => resume.resolve());
  let entered = false;
  return { started: started.promise, waiting: () => entered, wait() { entered = true; started.resolve(); return resume.promise; }, release: resume.resolve };
}

/**
 * The page's request helper as a page has it (`molisWorkRequest`): the request call with the shared failure view (`text`, `show`,
 * `toast`) on it. `createElement` makes the view's controls in the test's document; it defaults to the global one.
 */
export function pageRequest(ports: RequestPorts, createElement: (tag: string) => unknown = tag => globalThis.document.createElement(tag), doc?: UiViewDocument): UiRequest {
  const call = createUiRequest(ports, UI_HOST_CLIENT_CODES);
  const view = createUiFailureView({ createElement: createElement as never, copy: async () => {}, readText: ports.readText,
    setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>) });
  if (doc) view.install(doc);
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

/**
 * For a fake page with no real elements: the failure view it reaches through `molisWorkRequest` (`text`, `show`, `toast`, words only as in
 * `showFailureWords`), the element its own failure toast makes (`createFailureToast` asks the document for one), and every failure shown.
 */
export function fakeFailureView() {
  const shown: unknown[] = [];
  const show = (target: { textContent: string | null }, failure: unknown, fallback?: string) => { shown.push(failure); showFailureWords(target, failure, fallback); };
  const text = (failure: unknown, fallback?: string) => { const target = { textContent: "" as string | null }; showFailureWords(target, failure, fallback); return target.textContent ?? ""; };
  const element = () => ({ className: "", dataset: {} as Record<string, string>, textContent: "" as string | null, setAttribute() {}, remove() {} });
  return { shown, view: { show, toast: show, text }, element };
}
