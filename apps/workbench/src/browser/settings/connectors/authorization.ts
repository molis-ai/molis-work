import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { createConnectorAuthorizationMonitor as createAuthorizationMonitor } from "../../../scripts/connector-authorization-monitor.js";
import type { ConnectionPage, Protocol, Connected } from "./page.js";

type AuthorizationState = Awaited<ReturnType<Parameters<typeof createAuthorizationMonitor>[0]["read"]>>;

export function bindAuthorization(context: ConnectionPage) {
  const {
    box,
    click,
    protocolAction,
    api,
    protocolBody,
    connectionPath,
    stopWaiting,
    stateKey,
    remember,
    wait,
    isWaiting,
    output,
    make,
    busy,
    fail,
    resultFor,
    reload,
    itemOf,
    detailOf,
    showState,
    restoreState,
    step,
    settled,
    validate,
    completed,
    say,
  } = context;
  const reserveBrowser = () => {
    if (globalThis.molisWorkOpenExternalUrl) return null;
    const popup = window.open("", "_blank");
    if (popup) {
      popup.opener = null;
      popup.document.title = globalThis.t.text("workbench.connectors-settings.opening-official-authorization-page");
      popup.document.body.textContent = globalThis.t.text("workbench.connectors-settings.preparing-sign-please-wait");
    }
    return popup;
  };
  const openAuthorization = async (url: string, popup: Window | null) => {
    const target = new URL(url);
    if ((target.protocol !== "https:" && !isLoopbackHttpUrl(target)) || target.username || target.password)
      throw new Error(
        globalThis.t.text("workbench.connectors-settings.service-returned-invalid-authorization-address-please-retry"),
      );
    if (globalThis.molisWorkOpenExternalUrl) {
      await globalThis.molisWorkOpenExternalUrl(target.href);
      return true;
    }
    if (popup && !popup.closed) {
      popup.location.replace(target.href);
      return true;
    }
    return false;
  };
  const waitControls = (area: HTMLElement, url: string | null, session: { authorizationId: string }, poll: () => Promise<void>) => {
    const result = resultFor(area);
    output(result, globalThis.t.text("workbench.connectors-settings.waiting-sign-browser-after-sign-approve-ll-come"));
    const actions = make("div");
    actions.className = "settings-connector-actions";
    if (url) {
      const link = make("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = globalThis.t.text("workbench.connectors-settings.open-sign-page-again");
      link.className = "mw-btn mw-btn--secondary";
      actions.append(link);
    }
    const check = make("button");
    check.type = "button";
    check.className = "mw-btn mw-btn--secondary";
    check.textContent = globalThis.t.text("workbench.connectors-settings.i-ve-authorized-check-result");
    check.addEventListener("click", () => {
      void poll();
    });
    const cancel = make("button");
    cancel.type = "button";
    cancel.className = "mw-btn mw-btn--secondary";
    cancel.textContent = globalThis.t.text("workbench.connectors-settings.cancel-connection-request");
    cancel.addEventListener("click", async () => {
      try {
        if (session.authorizationId) await api("authorizations/" + session.authorizationId, undefined, "DELETE");
        stopWaiting();
        await reload(area.dataset.protocolService!);
      } catch (error) {
        fail(result, error);
      }
    });
    actions.append(check, cancel);
    result.append(actions);
  };
  const watchConnection = (
    area: HTMLElement,
    id: string | undefined,
    url: string | null,
    expires = Date.now() + 600000,
    authorizationId: string,
  ) => {
    stopWaiting();
    const service = area.dataset.protocolService!,
      replaces = area.dataset.replaces,
      item = itemOf(area);
    remember(stateKey, {
      service,
      method: area.dataset.protocol,
      id,
      expires,
      authorizationId,
      url,
      ...(replaces ? { replaces } : {}),
    });
    const start = area.querySelector<HTMLButtonElement>("[data-protocol-start]")!;
    busy(start, true);
    step(area, "login", 0, "running");
    showState(item, "running");
    const finish = () => {
      stopWaiting();
      busy(start, false);
    };
    const notice = {
      id,
      message: globalThis.t.text("workbench.connectors-settings.signed-below-what-account-can-do-now"),
      ...(replaces ? { replaces } : {}),
    };
    const refreshFailed = (error: unknown) => {
      finish();
      const result = resultFor(area);
      output(
        result,
        globalThis.t.text("workbench.connectors-settings.account-authorized-but-page-failed-refresh-reload-connection"),
        true,
      );
      if (error) {
        const detail = make("p");
        molisWorkRequest.show(detail, error);
        result.append(detail);
      }
      const retry = make("button");
      retry.type = "button";
      retry.className = "mw-btn mw-btn--secondary";
      retry.textContent = globalThis.t.text("workbench.connectors-settings.reload-connection-info");
      retry.addEventListener("click", async () => {
        busy(retry, true);
        try {
          await reload(service, notice);
        } catch (error) {
          refreshFailed(error);
        }
      });
      result.append(retry);
    };
    const monitor = createAuthorizationMonitor({
      read: async () => {
        try {
          const state = await api<{ status: AuthorizationState }>(
            "authorizations/" + encodeURIComponent(authorizationId),
            undefined,
            "GET",
          );
          return state.status;
        } catch (error) {
          if ((error as UiRequestFailure).status === 404) return "expired";
          throw error;
        }
      },
      connected: async () => {
        busy(start, false);
        step(area, "login", 1, "running");
        await reload(service, notice);
        settled();
      },
      ended: (status) => {
        finish();
        restoreState(item);
        step(area, "login", 0, status === "cancelled" ? "cancelled" : "failed");
        if (box.dataset.setupId) {
          reload(service).catch(refreshFailed);
          return;
        }
        output(
          resultFor(area),
          globalThis.t.text(
            status === "cancelled"
              ? "workbench.connectors-settings.not-connected-sign-page-was-closed-cancelled-service"
              : status === "expired"
                ? "workbench.connectors-settings.signing-timed-out-nothing-changed-here-can-connect"
                : "workbench.connectors-settings.sign-didn-t-finish-nothing-changed-here-if",
          ),
          status !== "cancelled",
        );
      },
      refreshFailed,
      alive: () => box.isConnected,
      expires,
      now: Date.now,
      schedule: (run, delay) => setTimeout(run, delay),
      unschedule: (timer) => clearTimeout(timer),
    });
    const session = {
      authorizationId,
      stop: () => {
        monitor.stop();
        busy(start, false);
      },
    };
    wait(session);
    waitControls(area, url, session, monitor.check);
  };
  const deviceFlow = async (area: HTMLElement, body: Protocol, popup: Window | null, name: string) => {
    const started = await api<{ verification_uri: string; expires_in: number; authorization_id: string; user_code: string }>(
      "methods/device/start",
      body,
    );
    watchConnection(area, undefined, started.verification_uri, Date.now() + started.expires_in * 1000, started.authorization_id);
    const code = make("p");
    code.textContent = globalThis.t.text("workbench.connectors-settings.enter-device-code-name-code", {
      name,
      code: started.user_code,
    });
    resultFor(area).prepend(code);
    say(code.textContent);
    await openAuthorization(started.verification_uri, popup);
  };
  click("[data-protocol-start]", async (button) => {
    const area = button.closest<HTMLElement>("[data-protocol]")!;
    const body = protocolBody(area),
      item = itemOf(area);
    if (!area.dataset.connectionId && !validate(area)) return;
    const popup = reserveBrowser();
    busy(button, true);
    output(resultFor(area), globalThis.t.text("workbench.connectors-settings.preparing-official-authorization"));
    try {
      let authorizationFlow;
      if (body.connection_id) {
        const existing = await api<{ authorization_flow: string; connection: { display_name: string } }>(
          connectionPath(body.connection_id),
          undefined,
          "GET",
        );
        authorizationFlow = existing.authorization_flow;
        if (!detailOf(area).querySelector<HTMLInputElement>("[data-connector-new-name]")?.value.trim())
          body.display_name = existing.connection.display_name;
      }
      if ("deviceLogin" in button.dataset && !body.client_id && authorizationFlow !== "oauth") {
        await deviceFlow(area, body, popup, button.dataset.deviceLogin!);
        return;
      }
      const payload = await api<Connected & { authorization_url?: string; authorization_id: string; manual_callback?: boolean }>(
        "methods/" + button.dataset.protocolStart + "/start",
        body,
      );
      const url = payload.authorization_url;
      const id = payload.connection_id || payload.connection?.connection_id;
      area.querySelectorAll<HTMLInputElement>("input[type=password]").forEach((input) => {
        input.value = "";
      });
      if (url) {
        const opened = await openAuthorization(url, popup);
        watchConnection(area, id, url, undefined, payload.authorization_id);
        if (!opened)
          say(
            (resultFor(area).querySelector("p")!.textContent = globalThis.t.text(
              "workbench.connectors-settings.browser-blocked-new-window-click-open-sign-page",
            )),
          );
        const manual = area.querySelector<HTMLElement>("[data-oauth-return]");
        if (manual) manual.hidden = !(payload.manual_callback || body.redirect_uri);
      } else {
        popup?.close();
        await completed(
          payload,
          body.service_id,
          globalThis.t.text("workbench.connectors-settings.tools-connected-can-now-view-available-tools"),
          area.dataset.replaces,
        );
      }
    } catch (error) {
      popup?.close();
      restoreState(item);
      if (area.querySelector<HTMLElement>("[data-connection-progress]")!) step(area, "login", 0, "failed");
      fail(resultFor(area), error);
    } finally {
      if (!isWaiting()) busy(button, false);
    }
  });
  protocolAction("[data-oauth-complete]", async (area) => {
    const result = await api<Connected>("methods/" + area.dataset.protocol + "/complete", protocolBody(area));
    await completed(
      result,
      area.dataset.protocolService!,
      globalThis.t.text("workbench.connectors-settings.authorization-complete"),
      area.dataset.replaces,
    );
  });
  click("[data-copy-code]", async (button) => {
    // Copies the <code> beside the button (a callback address, a command). Refused: it is selected, ready to copy by hand.
    const code = button.parentElement!.querySelector("code")!;
    if (
      (await window.molisCopy?.(button, code.textContent!, {
        done: globalThis.t.text("workbench.connectors-settings.copied"),
        failed: globalThis.t.text("workbench.connectors-settings.could-not-copy"),
      })) === false
    ) {
      const range = document.createRange();
      range.selectNodeContents(code);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    }
  });
  box.querySelectorAll<HTMLElement>("[data-oauth-callback], [data-mcp-callback]").forEach((node) => {
    const kind = node.hasAttribute("data-mcp-callback") ? "mcp" : "oauth";
    const address = new URL(node.dataset.callbackPath || "/api/settings/connectors/methods/" + kind + "/callback", location.origin);
    address.hostname = node.dataset.callbackHost || address.hostname;
    node.textContent = address.href;
  });
  return watchConnection;
}
