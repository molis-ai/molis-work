import type { ServerResponse } from "node:http";
import { ActionError, type ActionProgressEvent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteResponse, PluginRouteStreamLine } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_ROUTE_STREAM_LIMITS } from "@molis-ai/molis-work-plugin-sdk";
import { recordedCallIdField } from "./call-id-response.js";
import { withPluginInteraction } from "./plugin-interaction-answer.js";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { localizeActionErrorResponse, localizeWebErrorBody, readErrorWord, withPluginRefusalWords } from "./ui-error-words.js";
import { markMutationResponseFailed } from "./web-http.js";

/**
 * Answer a route that declares `stream: "ndjson"`. The plugin only hands progress events; this writes each as a `progress` line
 * with the fields an event has (whatever else it carried is dropped), and ends with the one `result` or `error` line, which
 * nothing else writes. Progress past its bounds stops the call (`stop`) and ends the stream with `actions.output_invalid`.
 * Nothing is written once the response has closed. An `error` line names the call the way a JSON refusal does (`call_id`).
 * `words` is the reader of the plugin whose route the Host called, when it is one: its refusal may name its own words (`withPluginRefusalWords`).
 */
export async function answerPluginRouteStream(response: ServerResponse,
  dispatch: (emit: (event: ActionProgressEvent) => void) => Promise<PluginRouteResponse | null>, stop: () => void,
  words?: () => PluginTextReader | null | undefined): Promise<boolean> {
  let lines = 0, progressBytes = 0, overflow = false;
  const write = (line: PluginRouteStreamLine): string => {
    const text = JSON.stringify(line) + "\n";
    if (!response.destroyed && !response.writableEnded) response.write(text);
    return text;
  };
  const emit = (event: ActionProgressEvent) => {
    if (overflow) return;
    const text = JSON.stringify({ type: "progress", stage: event.stage, progress: event.progress,
      ...(event.text_delta !== undefined ? { text_delta: event.text_delta } : {}) }) + "\n";
    const bytes = Buffer.byteLength(text);
    lines += 1; progressBytes += bytes;
    if (bytes > PLUGIN_ROUTE_STREAM_LIMITS.line_bytes || lines > PLUGIN_ROUTE_STREAM_LIMITS.lines || progressBytes > PLUGIN_ROUTE_STREAM_LIMITS.progress_bytes) {
      overflow = true; stop(); return;
    }
    if (!response.destroyed && !response.writableEnded) response.write(text);
  };
  response.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.flushHeaders();
  const overflowError = () => new ActionError("actions.output_invalid", readErrorWord("common.error.stream-overflow"));
  try {
    const result = await dispatch(emit);
    if (overflow) {
      markMutationResponseFailed(response);
      write(errorLine(overflowError()));
    } else if (!result) {
      markMutationResponseFailed(response);
      write(errorLine(new ActionError("actions.missing", readErrorWord("common.error.endpoint-not-found"))));
    } else if (result.status >= 200 && result.status < 300) {
      write({ type: "result", result: withPluginInteraction(result.body) });
    } else {
      markMutationResponseFailed(response);
      write(refusalLine({ status: result.status, body: withPluginRefusalWords(result.status, result.body, words?.()) }));
    }
  } catch (error) {
    markMutationResponseFailed(response);
    write(errorLine(overflow ? overflowError() : error));
  } finally {
    // Always end the response (even if the client disconnected mid-stream) so 2xx commits settle their mutation key as complete while failed streams stay released via markMutationResponseFailed.
    if (!response.writableEnded) response.end();
  }
  return true;
}

function errorLine(error: unknown): PluginRouteStreamLine {
  const refusal = localizeActionErrorResponse(error);
  return refusalLine({ status: refusal.status, body: refusal.body });
}

/** The same fields a JSON route's refusal carries, as one line. Its `call_id` is the Host's recorded number, never one the plugin's body names. */
function refusalLine(result: Pick<PluginRouteResponse, "status" | "body">): PluginRouteStreamLine {
  const localized = localizeWebErrorBody(result.status, result.body);
  const body = (localized ?? {}) as { code?: unknown; error?: unknown; details?: unknown };
  return { type: "error", status: result.status, code: typeof body.code === "string" ? body.code : "actions.execution_failed",
    error: typeof body.error === "string" ? body.error : readErrorWord("common.error.internal"), ...recordedCallIdField(),
    ...(body.details && typeof body.details === "object" ? { details: body.details as Readonly<Record<string, unknown>> } : {}) };
}
