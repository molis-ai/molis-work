export class GatewayError extends Error {
  constructor(status, code, options = {}) {
    const config = typeof options === 'string' ? { message: options } : (options ?? {});
    super(config.message ?? code);
    this.name = 'GatewayError';
    this.status = status;
    this.code = code;
    this.retryable = Boolean(config.retryable);
    this.billedUnits = config.billedUnits ?? null;
    this.details = config.details ?? null;
    this.available = config.available ?? null;
  }
}

export const GATEWAY_HEADERS = Object.freeze({
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
});

export const EFFECTIVE_MAX_OUTPUT_HEADER = 'X-Molis-Effective-Max-Output-Tokens';

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  return Response.json(body, { status, headers: { ...GATEWAY_HEADERS, ...extraHeaders } });
}

export function errorResponse(error, requestId) {
  const status = error instanceof GatewayError ? error.status : 500;
  const code = error instanceof GatewayError ? error.code : 'INTERNAL_ERROR';
  const message = error instanceof Error && error.message ? error.message : code;
  const retryable = error instanceof GatewayError ? Boolean(error.retryable) : false;
  const details = error instanceof GatewayError ? error.details : null;
  const available = error instanceof GatewayError ? error.available : null;
  // Only a retryable admission refusal predates the hold and provider dispatch.
  const billedUnits = code === 'SYNC_RATE_LIMITED' && retryable ? '0' : error?.billedUnits;
  const payload = {
    ...(billedUnits != null ? { billedUnits } : {}),
    error: {
      code,
      message,
      type: 'molis_gateway_error',
      param: null,
      retryable,
      ...(details ? { details } : {}),
    },
    code,
    message,
    retryable,
    requestId,
  };
  if (details) payload.details = details;
  if (available !== null && available !== undefined) payload.available = available;
  return jsonResponse(payload, status);
}
