export class GatewayError extends Error {
  constructor(status, code, message = code) {
    super(message);
    this.name = 'GatewayError';
    this.status = status;
    this.code = code;
  }
}

export const GATEWAY_HEADERS = Object.freeze({
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
});

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  return Response.json(body, { status, headers: { ...GATEWAY_HEADERS, ...extraHeaders } });
}

export function errorResponse(error, requestId) {
  const status = error instanceof GatewayError ? error.status : 500;
  const code = error instanceof GatewayError ? error.code : 'INTERNAL_ERROR';
  return jsonResponse({
    error: { code, message: code, type: 'molis_gateway_error', param: null },
    code,
    message: code,
    requestId,
  }, status);
}
