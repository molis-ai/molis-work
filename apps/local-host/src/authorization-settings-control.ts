import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { captureWebSessionAuthority } from "@molis-ai/molis-work-host-base";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { requestAbortSignal } from "./web-http.js";

/** Captures the local management request before its body or any owner is read. */
export function webEffectControl(
  request: IncomingMessage,
  response: ServerResponse,
  host?: Pick<MolisWorkLocalHost, "lifecycle">,
  accountCurrent?: () => void,
) {
  const sessionCurrent = captureWebSessionAuthority();
  const disconnected = requestAbortSignal(
    request,
    response,
    new ActionError("actions.cancelled", "Request disconnected", { text_key: "common.error.cancelled" }),
  );
  const assertCurrent = () => {
    sessionCurrent();
    requireSynchronous(accountCurrent?.());
    if (host && host.lifecycle() !== "running") {
      throw new ActionError("actions.host_closed", "Host is closing", { text_key: "common.error.unavailable" });
    }
    if (disconnected.signal.aborted || response.destroyed || request.aborted) {
      throw new ActionError("actions.cancelled", "Request disconnected", { text_key: "common.error.cancelled" });
    }
  };
  return { signal: disconnected.signal, assertCurrent, beforeEffect: assertCurrent, dispose: disconnected.dispose };
}

export function authorizationSettingsControl(
  request: IncomingMessage,
  response: ServerResponse,
  host?: Pick<MolisWorkLocalHost, "lifecycle">,
  accountCurrent?: () => void,
) {
  const requestControl = webEffectControl(request, response, host, accountCurrent);
  const assertCurrent = () => {
    requestControl.assertCurrent();
    if (pluginPageRequest(request) || request.headers["x-molis-plugin-page"] !== undefined || request.headers["x-molis-context-page"] !== undefined) {
      throw new ActionError("actions.forbidden", "Management entry required for permissions", { text_key: "workbench.authorization.error.personal" });
    }
  };
  return { signal: requestControl.signal, assertCurrent, beforeEffect: assertCurrent, dispose: requestControl.dispose };
}
