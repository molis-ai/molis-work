import { GatewayError } from './errors.mjs';

const VERIFY_PATH = '/internal/v1/subjects/verify';

/**
 * Verify the caller's Bearer token through AuthInternal (or the local loopback Auth origin).
 * The userId always comes from Auth; clients never supply it.
 */
export async function verifySubject(env, { authorization, teamId, requestId }) {
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')
    || authorization.length < 8 || authorization.length > 16384) {
    throw new GatewayError(401, 'UNAUTHENTICATED');
  }
  if (!env.AUTH_INTERNAL_SECRET) throw new GatewayError(503, 'AUTH_UNAVAILABLE');
  const owner = teamId ? { kind: 'TENANT', id: teamId } : { kind: 'USER' };
  const headers = {
    Authorization: authorization,
    'Content-Type': 'application/json',
    'X-Molis-Internal-Secret': env.AUTH_INTERNAL_SECRET,
    'X-Request-Id': requestId,
  };
  const body = JSON.stringify({
    product: 'WORK',
    scopeId: 'subscription-management',
    owner,
    sessionScope: 'ANY',
  });
  let response;
  try {
    if (env.AuthInternal?.fetch) {
      response = await env.AuthInternal.fetch(new Request('https://auth.internal' + VERIFY_PATH, {
        method: 'POST', redirect: 'manual', headers, body,
      }));
    } else if (env.DEPLOYMENT_MODE === 'local' && typeof env.AUTH_ORIGIN === 'string' && env.AUTH_ORIGIN) {
      response = await fetch(new URL(VERIFY_PATH, env.AUTH_ORIGIN), {
        method: 'POST', redirect: 'manual', headers, body,
      });
    } else {
      throw new GatewayError(503, 'AUTH_UNAVAILABLE');
    }
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError(503, 'AUTH_UNAVAILABLE');
  }
  if (response.status === 200) {
    let payload;
    try { payload = await response.json(); } catch { throw new GatewayError(503, 'AUTH_UNAVAILABLE'); }
    const data = payload?.data ?? payload;
    if (!data || typeof data.userId !== 'string' || !data.userId) {
      throw new GatewayError(503, 'AUTH_UNAVAILABLE');
    }
    const ownerResult = data.owner && typeof data.owner === 'object' ? data.owner : owner;
    const ownerKind = ownerResult?.kind ?? data.ownerKind;
    const tenantStatus = data.tenantStatus ?? data.tenant_status ?? null;
    if (teamId) {
      if (ownerKind !== 'TENANT' || (ownerResult?.id !== undefined && ownerResult.id !== teamId)) {
        throw new GatewayError(403, 'FORBIDDEN');
      }
      if (tenantStatus !== 'ACTIVE') throw new GatewayError(403, 'TENANT_DISABLED');
    } else if (ownerKind !== undefined && ownerKind !== 'USER') {
      throw new GatewayError(403, 'FORBIDDEN');
    }
    return {
      userId: data.userId,
      displayName: typeof data.displayName === 'string' ? data.displayName : null,
      owner: ownerResult,
      role: typeof data.role === 'string' ? data.role : null,
      tenantStatus,
    };
  }
  if (response.status === 401) throw new GatewayError(401, 'UNAUTHENTICATED');
  if (response.status === 403 || response.status === 404) throw new GatewayError(403, 'FORBIDDEN');
  throw new GatewayError(503, 'AUTH_UNAVAILABLE');
}
