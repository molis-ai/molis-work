import { ACTION_ERROR_TEXT_KEYS, type ActionError, type ActionErrorOptions } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind, actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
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

/** IM keeps its protocol statuses (including 401 and 415). The standalone page has no text provider and reads by code. */
export function collaborationRefusal(error: ImError | ActionError) {
  const { body, status } = actionErrorResponse(error);
  const text_key = body.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)];
  return { status: error instanceof ImError ? error.status : status,
    body: { ...body, text_key, error: tryUiText(text_key, body.text_args) ?? "" } };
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
