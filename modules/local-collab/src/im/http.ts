import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { collaborationRefusal, ImError } from "../errors.js";

// L5-16: local IM parses the complete JSON request in memory.
const MAX_BODY_BYTES = 64_000;
export function readImBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") throw new ImError("im.invalid_content_type", "Expected a JSON message request", 415, { text_key: "common.error.invalid" });
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks: Buffer[] = [];
    let finished = false;
    const fail = (error: Error) => {
      if (finished) return;
      finished = true;
      chunks.length = 0;
      reject(error);
    };
    request.on("data", (chunk: Buffer | string) => {
      if (finished) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > MAX_BODY_BYTES) { fail(new ImError("im.body_too_large", "IM request exceeds the local buffer limit", 413, { text_key: "workbench.local-collab.error.message-too-large", text_args: { bytes: MAX_BODY_BYTES } })); return; }
      chunks.push(buffer);
    });
    request.once("aborted", () => fail(new ImError("im.request_aborted", "IM request aborted", 400, { text_key: "workbench.local-collab.error.send-aborted" })));
    request.once("error", () => fail(new ImError("im.request_failed", "Failed to read IM request", 400, { text_key: "workbench.local-collab.error.send-failed" })));
    request.once("end", () => {
      if (finished) return;
      try {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("object required");
        finished = true;
        resolve(body as Record<string, unknown>);
      } catch { fail(new ImError("im.invalid_json", "Expected a JSON message object", 400, { text_key: "common.error.invalid" })); }
    });
  });
}

export function imJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" });
  response.end(JSON.stringify(value));
}

export function imFailure(response: ServerResponse, error: unknown): void {
  const failure = collaborationRefusal(imRefusal(error));
  imJson(response, failure.status, failure.body);
}

function imRefusal(error: unknown): ImError | ActionError {
  if (error instanceof ActionError || error instanceof ImError) return error;
  // An injected identity provider can refuse with its own class. Only the code and status cross this boundary.
  if (error instanceof Error && "status" in error && [400, 401, 403, 409, 422].includes(Number(error.status))
    && "code" in error && typeof error.code === "string") {
    const status = Number(error.status);
    return new ImError(error.code, "Identity provider refused the request", status,
      status === 401 || status === 403 ? { text_key: "common.error.forbidden" }
        : status === 409 ? { text_key: "common.error.conflict" } : { text_key: "common.error.invalid" });
  }
  return new ImError("im.internal", "Unhandled IM request failure", 500, { text_key: "workbench.local-collab.error.request-failed" });
}
