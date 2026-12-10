export class ImError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message); }
}

export function textInput(value: unknown, label: string, max?: number): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\u0000")) {
    throw new ImError("im.invalid_input", `${label}须为非空文字，且不能包含空字符`);
  }
  if (max !== undefined && value.length > max) throw new ImError("im.invalid_input", `${label}不能超过 ${max} 字`);
  return value.trim();
}

export function clientId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new ImError("im.invalid_client_id", "请使用有效的消息提交标识");
  }
  return value;
}
