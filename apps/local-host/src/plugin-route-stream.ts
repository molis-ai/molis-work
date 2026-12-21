import type { ServerResponse } from "node:http";
import { ActionError, isActionRecovery, type ActionProgressEvent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteResponse, PluginRouteStreamLine } from "@molis-ai/molis-work-contracts/platform/plugin";
import { recordedCallIdField } from "./call-id-response.js";
import { withPluginInteraction } from "./plugin-interaction-answer.js";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { localizeActionErrorResponse, localizeWebErrorBody, readErrorWord } from "@molis-ai/molis-work-host-base";
import { restoredPlatformRefusal } from "./extension-host/extension-host.js";
import { routeRefusal } from "@molis-ai/molis-work-plugin-runtime";
import { markMutationResponseFailed } from "./web-http.js";

/**
 * Answer a route that declares `stream: "ndjson"`. The plugin only hands progress events; this writes each as a `progress` line
 * with the fields an event has (whatever else it carried is dropped), honoring socket back-pressure with no artificial line or
 * byte caps (decision 70), and ends with the one `result` or `error` line, which nothing else writes.
 * Nothing is written once the response has closed. An `error` line names the call the way a JSON refusal does (`call_id`).
 * `words` is the reader of the plugin whose route the Host called, when it is one: its refusal may name its own words.
 */
export async function answerPluginRouteStream(response: ServerResponse,
  dispatch: (emit: (event: ActionProgressEvent) => void) => Promise<PluginRouteResponse | null>, _stop?: () => void,
  words?: () => PluginTextReader | null | undefined): Promise<boolean> {
  const pending: string[] = [];
  let draining = false;
  let drainWaiters: Array<() => void> = [];
  const resolveDrain = () => {
    const waiters = drainWaiters;
    drainWaiters = [];
    for (const resolve of waiters) resolve();
  };
  const onClose = () => {
    pending.length = 0;
    draining = false;
    resolveDrain();
  };
  response.once("close", onClose);
  const flush = () => {
    draining = false;
    while (pending.length > 0 && !response.destroyed && !response.writableEnded) {
      const chunk = pending.shift()!;
      if (!response.write(chunk)) {
        draining = true;
        response.once("drain", flush);
        return;
      }
    }
    if (response.destroyed || response.writableEnded) pending.length = 0;
    resolveDrain();
  };
  const enqueue = (text: string) => {
    if (response.destroyed || response.writableEnded) return;
    if (draining) { pending.push(text); return; }
    if (!response.write(text)) {
      draining = true;
      response.once("drain", flush);
    }
  };
  const waitDrained = async () => {
    if (!draining || response.destroyed || response.writableEnded) return;
    await new Promise<void>(resolve => { drainWaiters.push(resolve); });
  };
  const write = (line: PluginRouteStreamLine): string => {
    const text = JSON.stringify(line) + "\n";
    enqueue(text);
    return text;
  };
  const emit = (event: ActionProgressEvent) => {
    const text = JSON.stringify({ type: "progress", stage: event.stage, progress: event.progress,
      ...(event.text_delta !== undefined ? { text_delta: event.text_delta } : {}) }) + "\n";
    enqueue(text);
  };
  response.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.flushHeaders();
  try {
    const result = await dispatch(emit);
    await waitDrained();
    if (!result) {
      markMutationResponseFailed(response);
      write(errorLine(new ActionError("actions.missing", "Streamed plugin route not found", { text_key: "common.error.endpoint-not-found" })));
    } else if (result.status >= 200 && result.status < 300) {
      write({ type: "result", result: withPluginInteraction(result.body) });
    } else {
      markMutationResponseFailed(response);
      write(refusalLine(result, words?.()));
    }
    await waitDrained();
  } catch (error) {
    markMutationResponseFailed(response);
    await waitDrained();
    write(errorLine(error));
    await waitDrained();
  } finally {
    response.off("close", onClose);
    response.off("drain", flush);
    pending.length = 0;
    // Always end the response (even if the client disconnected mid-stream) so 2xx commits settle their mutation key as complete while failed streams stay released via markMutationResponseFailed.
    if (!response.writableEnded) response.end();
  }
  return true;
}

function formatStreamErrorLine(status: number, localized: unknown): PluginRouteStreamLine {
  const body = (localized ?? {}) as { code?: unknown; error?: unknown; details?: unknown; recovery?: unknown };
  return { type: "error", status, code: typeof body.code === "string" ? body.code : "actions.execution_failed",
    error: typeof body.error === "string" ? body.error : readErrorWord("common.error.internal"), ...recordedCallIdField(),
    ...(isActionRecovery(body.recovery) ? { recovery: body.recovery } : {}),
    ...(body.details && typeof body.details === "object" ? { details: body.details as Readonly<Record<string, unknown>> } : {}) };
}

function errorLine(error: unknown): PluginRouteStreamLine {
  const refusal = localizeActionErrorResponse(error);
  return formatStreamErrorLine(refusal.status, refusal.body);
}

/**
 * The refusal a route's answer stands for when it is not the plugin's own words: the router's own, one the Host knows the owner of that the
 * handler let through (`routeRefusal`), or a Host refusal a plugin's process handed back as it was given (`restoredPlatformRefusal`). It
 * reads as its owner raised it; any other answer is the plugin's, read only in the words it may name.
 */
export function ownedRouteRefusal(result: PluginRouteResponse): unknown {
  return routeRefusal(result) ?? restoredPlatformRefusal(result.body);
}

/** The same fields a JSON route's refusal carries, as one line. Its `call_id` is the Host's recorded number, never one the plugin's body names. */
function refusalLine(result: PluginRouteResponse, reader?: PluginTextReader | null): PluginRouteStreamLine {
  const owned = ownedRouteRefusal(result);
  if (owned) return errorLine(owned);
  return formatStreamErrorLine(result.status, localizeWebErrorBody(result.status, result.body, undefined, reader));
}
