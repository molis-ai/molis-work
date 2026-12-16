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
