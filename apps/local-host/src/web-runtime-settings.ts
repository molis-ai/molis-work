import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { readProductEnv } from "@molis-ai/molis-work-storage";
import type { IncomingMessage, ServerResponse } from "node:http";
import { webEffectControl } from "./authorization-settings-control.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { decodeLocalWebPathPart, sendLocalWebRefusal, sendLocalWebJson as sendJson, readLocalWebBody as readBody } from "./web-http.js";
import type { RuntimeIntegrationService } from "./installer/runtime-integration.js";
import { isSupportedRuntimeId, type SupportedRuntimeId } from "./installer/runtime-integration-contract.js";
import type { MolisWorkWebServiceManager } from "./installer/web-service.js";
import type { MolisWorkWebServiceAction } from "./installer/web-service-contract.js";
import { hostLog } from "@molis-ai/molis-work-host-base";

export function serviceProcessId(): number {
  const inherited = Number(readProductEnv("WEB_SERVICE_PROCESS_ID"));
  return Number.isSafeInteger(inherited) && inherited > 0 ? inherited : process.pid;
}

function supportedRuntimeId(value: string): SupportedRuntimeId | null {
  return isSupportedRuntimeId(value) ? value : null;
}

export async function handleLocalRuntimeSettingsHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  runtimeIntegrations: RuntimeIntegrationService,
  webService: MolisWorkWebServiceManager,
  assertAccountCurrent?: () => void,
  host?: Pick<MolisWorkLocalHost, "lifecycle">,
): Promise<boolean> {
  if (request.method === "GET" && url.pathname === "/api/settings/runtimes") {
    sendJson(response, 200, { runtimes: await runtimeIntegrations.detectAll() });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/api/settings/web-service") {
    sendJson(response, 200, await webService.detect());
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/settings/web-service/plan") {
    const control = webEffectControl(request, response, host, assertAccountCurrent);
    try {
      control.assertCurrent();
      const body = await readBody(request);
      control.assertCurrent();
      const action = typeof body.action === "string"
        && ["install", "start", "stop", "restart", "remove"].includes(body.action)
        ? body.action as MolisWorkWebServiceAction
        : null;
      if (!action) {
        sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid resident service operation", { text_key: "common.error.invalid" }));
        return true;
      }
      sendJson(response, 200, await webService.prepare(action));
    } catch (error) {
      sendLocalWebRefusal(response, error);
    } finally {
      control.dispose();
    }
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/settings/web-service/confirm") {
    const control = webEffectControl(request, response, host, assertAccountCurrent);
    try {
      control.assertCurrent();
      const body = await readBody(request);
      control.assertCurrent();
      const planId = typeof body.plan_id === "string" ? body.plan_id : "";
      const decision = body.decision === "confirmed" || body.decision === "declined" ? body.decision : null;
      if (!planId || !decision) {
        sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Missing service plan or decision", { text_key: "workbench.web.error.confirm-plan" }));
        return true;
      }
      const confirmation = await webService.confirmFromWeb({ plan_id: planId, decision }, serviceProcessId(), control.assertCurrent);
      if (confirmation.afterResponse) {
        response.once("finish", () => {
          void confirmation.afterResponse!().catch((error) => hostLog.error("web", "restart_failed", error));
        });
      }
      sendJson(response, confirmation.result.status === "restarting" ? 202 : 200, confirmation.result);
    } catch (error) {
      sendLocalWebRefusal(response, error);
    } finally {
      control.dispose();
    }
    return true;
  }
  const runtimePlanMatch = url.pathname.match(/^\/api\/settings\/runtimes\/([^/]+)\/plan$/);
  if (request.method === "POST" && runtimePlanMatch) {
    const control = webEffectControl(request, response, host, assertAccountCurrent);
    try {
      control.assertCurrent();
      const runtimeId = supportedRuntimeId(decodeLocalWebPathPart(runtimePlanMatch[1]));
      const body = await readBody(request);
      control.assertCurrent();
      const action = body.action === "connect" || body.action === "remove" ? body.action : null;
      if (!runtimeId || !action) {
        sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid runtime integration request", { text_key: "common.error.invalid" }));
        return true;
      }
      sendJson(response, 200, await runtimeIntegrations.prepare(runtimeId, action));
    } catch (error) {
      sendLocalWebRefusal(response, error);
    } finally {
      control.dispose();
    }
    return true;
  }
  const runtimeConfirmMatch = url.pathname.match(/^\/api\/settings\/runtimes\/([^/]+)\/confirm$/);
  if (request.method === "POST" && runtimeConfirmMatch) {
    const control = webEffectControl(request, response, host, assertAccountCurrent);
    try {
      control.assertCurrent();
      const runtimeId = supportedRuntimeId(decodeLocalWebPathPart(runtimeConfirmMatch[1]));
      const body = await readBody(request);
      control.assertCurrent();
      const decision = body.decision === "confirmed" || body.decision === "declined" ? body.decision : null;
      const planId = typeof body.plan_id === "string" ? body.plan_id.trim() : "";
      if (!runtimeId || !decision || !planId) {
        sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Missing runtime plan or decision", { text_key: "workbench.web.error.confirm-plan" }));
        return true;
      }
      const result = await runtimeIntegrations.confirm({ runtime_id: runtimeId, plan_id: planId, decision }, control.assertCurrent);
      const successful = ["connected", "already_connected", "removed", "already_removed", "declined"].includes(result.status);
      sendJson(response, successful ? 200 : 409, result);
    } catch (error) {
      sendLocalWebRefusal(response, error);
    } finally {
      control.dispose();
    }
    return true;
  }
  return false;
}
