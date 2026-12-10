export class ImError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message); }
}

/**
 * A text field, trimmed at its ends only. A field given no `max` (a progress note, the next step) is kept whole (decision 91):
 * the request body's 64 KiB (L5) is its only bound.
 */
export function textInput(value: unknown, label: string, max?: number): string {
  if (typeof value !== "string" || !value.trim() || (max !== undefined && value.length > max) || value.includes("\u0000")) {
    throw new ImError("im.invalid_input", max === undefined ? `${label}不能为空` : `${label}不能为空，且不能超过 ${max} 字`);
  }
  return value.trim();
}

export function clientId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new ImError("im.invalid_client_id", "请使用有效的消息提交标识");
  }
  return value;
}
