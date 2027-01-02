import type { IncomingMessage, ServerResponse } from "node:http";
import { ACTION_ERROR_TEXT_KEYS, type ActionError, type ActionErrorOptions } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind, actionErrorResponse, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

type Words = { text_key: string; text_args?: ActionErrorOptions["text_args"] };

export class ImError extends Error {
  declare readonly text_key?: string;
  declare readonly text_args?: Words["text_args"];

  constructor(readonly code: string, message: string, readonly status = 400, words?: Words) {
    super(message);
    Object.assign(this, words);
  }
}

/** IM keeps its protocol statuses (including 401 and 415). Resolves `text_key` via the active UI text context or the request's locale reader. */
export function collaborationRefusal(
  error: ImError | ActionError,
  localize?: (key: string, args?: ActionErrorOptions["text_args"]) => string | undefined,
) {
  const { body, status } = actionErrorResponse(error);
  const text_key = body.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)];
  return {
    status: error instanceof ImError ? error.status : status,
    body: { ...body, text_key, error: tryUiText(text_key, body.text_args) ?? localize?.(text_key, body.text_args) ?? "" },
  };
}

const INPUT_WORDS = {
  id: { text_key: "common.error.invalid" },
  name: { text_key: "workbench.local-collab.error.name-required" },
  device: { text_key: "workbench.local-collab.error.device-name-required" },
  code: { text_key: "workbench.local-collab.error.code-required" },
  project: { text_key: "workbench.project-settings.enter-project-name" },
  progress: { text_key: "workbench.local-collab.error.progress-required" },
  followup: { text_key: "workbench.local-collab.error.followup-invalid" },
  room: { text_key: "workbench.local-collab.error.room-name-required" },
  thread: { text_key: "workbench.local-collab.error.thread-title-required" },
  first: { text_key: "workbench.local-collab.error.first-message-required" },
  message: { text_key: "workbench.local-collab.error.message-required" },
  conclusion: { text_key: "workbench.local-collab.error.conclusion-required" },
  note: { text_key: "workbench.local-collab.error.note-invalid" },
} as const;

export function textInput(value: unknown, field: keyof typeof INPUT_WORDS, max?: number): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\u0000")) {
    throw new ImError("im.invalid_input", `Invalid or empty IM field: ${field}`, 400, INPUT_WORDS[field]);
  }
  if (max !== undefined && value.length > max) {
    throw new ImError("im.invalid_input", `IM field ${field} exceeds ${max} characters`, 400, field === "code"
      ? { text_key: "workbench.local-collab.error.code-too-long", text_args: { max } }
      : { text_key: "common.error.invalid" });
  }
  return value.trim();
}

export function clientId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new ImError("im.invalid_client_id", "Invalid IM client request ID", 400, { text_key: "common.error.invalid" });
  }
  return value;
}

export function integerQuery(query: URLSearchParams, name: string, fallback: number | null, max = Number.MAX_SAFE_INTEGER): number | null {
  const values = query.getAll(name);
  if (!values.length) return fallback;
  const raw = values[0]!;
  if (values.length !== 1 || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) > max) {
    throw new ImError("im.invalid_cursor", "Invalid IM page parameter", 400, { text_key: "common.error.invalid" });
  }
  return Number(raw);
}

export interface JsonBodyOptions {
  maxBytes: number;
  contentTypeError: () => ImError;
  tooLargeError: () => ImError;
  invalidJsonError: () => ImError;
  abortedError?: () => ImError;
  failedError?: () => ImError;
}

export function readJsonBody(request: IncomingMessage, options: JsonBodyOptions): Promise<Record<string, unknown>> {
  const contentType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") throw options.contentTypeError();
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
      if (bytes > options.maxBytes) {
        fail(options.tooLargeError());
        return;
      }
      chunks.push(buffer);
    });
    request.once("aborted", () => fail((options.abortedError ?? options.invalidJsonError)()));
    request.once("error", () => fail((options.failedError ?? options.invalidJsonError)()));
    request.once("end", () => {
      if (finished) return;
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!isRecord(parsed)) throw new Error("object required");
        finished = true;
        resolve(parsed as Record<string, unknown>);
      } catch {
        fail(options.invalidJsonError());
      }
    });
  });
}

export function writeJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
}
