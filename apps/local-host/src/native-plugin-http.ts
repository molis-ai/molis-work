import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { recordedCallId } from "@molis-ai/molis-work-kernel";
import { withPluginInteraction } from "./plugin-callers.js";

/** The header that carries the number of the operation an answer belongs to. */
const CALL_ID_HEADER = "x-molis-work-call-id";

const isErrorBody = (body: unknown): body is Record<string, unknown> =>
  isRecord(body) && ("error" in body || "code" in body);

/**
 * What a JSON answer says of the operation it answers: its number, but only when the call log holds a row for the operation, so the number a
 * person copies from an error can always be looked up. The header goes on every such answer; the number joins the body only of an error
 * (status 400 or more, an object with `error` or `code`), where `call_id` is the name reserved for it. An answer to an operation that left
 * no row (refused at the door, a read that worked and then a 404 the route judged) carries nothing: a `call_id` the error body already
 * had (a plugin route's own) is dropped, not passed on.
 */
export function withRecordedCallId(status: number, body: unknown): { headers: Record<string, string>; body: unknown } {
  const id = recordedCallId();
  if (!(status >= 400 && isErrorBody(body))) return { headers: id ? { [CALL_ID_HEADER]: id } : {}, body };
  const { call_id: _named, ...error } = body;
  return id ? { headers: { [CALL_ID_HEADER]: id }, body: { ...error, call_id: id } } : { headers: {}, body: error };
}

/**
 * For an answer that is not an error but must still tell the process that asked which operation it was (the gateway to a forwarding MCP
 * process, which has no response headers to read): `{ call_id }` when the operation has a row in the call log, else nothing.
 */
export function recordedCallIdField(): { call_id?: string } {
  const id = recordedCallId();
  return id ? { call_id: id } : {};
}

/** L5-16. Admission budget for local routes that buffer and parse a complete JSON body. */
export const LOCAL_JSON_CONTROL_BYTES = 256 * 1024;

export interface NativePluginJsonResult {
  readonly status: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly bytes?: Uint8Array;
  /** A file on this device the Host sends as it reads it, instead of `bytes`. */
  readonly file?: string;
  readonly filename?: string;
  readonly mime?: string;
}

export function matchesNativePluginPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function readRequestBytes(
  request: IncomingMessage,
  maxBytes: number,
  tooLargeError: () => ActionError = () => new ActionError("actions.input_too_large", "Plugin request body exceeds limit", { text_key: "common.error.too-large" }),
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0, settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true; chunks.length = 0; reject(error);
    };
    const aborted = () => fail(new ActionError("actions.cancelled", "Plugin request cancelled", { text_key: "common.error.cancelled" }));
    if (request.aborted) return aborted();
    // Keep draining after a refusal so the edge can answer 413, without retaining or decoding later bytes.
    request.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      bytes += buffer.length;
      if (bytes > maxBytes) fail(tooLargeError());
      else chunks.push(buffer);
    });
    request.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, bytes));
      chunks.length = 0;
    });
    request.on("error", fail);
    request.on("aborted", aborted);
  });
}

export function readRequestJson(
  request: IncomingMessage,
  maxBytes: number,
  tooLargeError?: () => ActionError,
): Promise<unknown> {
  return readRequestBytes(request, maxBytes, tooLargeError).then(bytes => {
    try { return bytes.length ? JSON.parse(bytes.toString("utf8")) as unknown : {}; }
    catch { throw new ActionError("actions.input_invalid", "Malformed JSON request", { kind: "invalid", text_key: "common.error.invalid" }); }
  });
}

export async function readNativePluginJsonBody(
  request: IncomingMessage,
  maxBytes = 1_000_000,
): Promise<Record<string, unknown>> {
  const body = await readRequestJson(request, maxBytes);
  if (!isRecord(body)) {
    throw new ActionError("actions.input_invalid", "Expected a JSON object", { kind: "invalid", text_key: "common.error.invalid" });
  }
  return body as Record<string, unknown>;
}

export function writeNativePluginJsonResponse(response: ServerResponse, result: NativePluginJsonResult): void {
  const answer = withRecordedCallId(result.status, result.body ?? {});
  response.writeHead(result.status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...result.headers,
    ...answer.headers,
  });
  response.end(JSON.stringify(answer.body));
}

export async function dispatchNativePluginJsonHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  options: {
    readonly prefix: string;
    readonly maxBodyBytes?: number;
    readonly readBody?: (request: IncomingMessage) => Promise<Record<string, unknown>>;
    handle(input: {
      method: "GET" | "POST";
      pathname: string;
      query: URLSearchParams;
      body: Record<string, unknown>;
    }): Promise<NativePluginJsonResult | null>;
    write?(response: ServerResponse, result: NativePluginJsonResult): void;
  },
): Promise<boolean> {
  if (!matchesNativePluginPrefix(url.pathname, options.prefix)) return false;
  const method = request.method;
  if (method !== "GET" && method !== "POST") return false;
  const write = options.write ?? writeNativePluginJsonResponse;
  try {
    const body = method === "GET" ? {} : await (options.readBody?.(request) ?? readNativePluginJsonBody(request, options.maxBodyBytes));
    const result = await options.handle({
      method,
      pathname: url.pathname,
      query: url.searchParams,
      body,
    });
    if (!result) return false;
    write(response, { ...result, body: withPluginInteraction(result.body) });
    return true;
  } catch (error) {
    const refusal = localizeActionErrorResponse(error);
    write(response, { ...refusal, body: withPluginInteraction(refusal.body) });
    return true;
  }
}
