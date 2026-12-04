import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createAccountSessionManager } from '@molis-ai/molis-work-service-account';
import { trialAccountConfig } from '../../examples/personal-trial-tools/mock-auth.mjs';

export async function openAccount(rtt) {
  const config = trialAccountConfig('http://127.0.0.1:8787', 'http://127.0.0.1:4173');
  const now = Date.now();
  const stamp = delta => new Date(now + delta).toISOString();
  const session = { loginSessionId: 'login-baseline', applicationId: config.applicationId, clientId: config.clientId,
    authenticatedAt: stamp(-1000), lastActiveAt: stamp(0), idleExpiresAt: stamp(86400000), absoluteExpiresAt: stamp(86400000 * 3), sessionRevision: 0 };
  const user = { issuer: config.authOrigin, userId: 'alice', displayName: 'Alice', email: null, avatarUrl: null, version: 0 };
  const tokens = { accessToken: 'synthetic-personal-sync-access-token', refreshToken: 'synthetic-personal-sync-refresh-token',
    tokenType: 'Bearer', accessExpiresAt: stamp(900000), session };
  const calls = [];
  const peer = side => async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    assert.equal(url.origin, config.authOrigin);
    assert.equal(req.headers.get('authorization'), 'Bearer ' + tokens.accessToken);
    assert.ok(['/api/v2/sessions/current', '/api/v2/users/me'].includes(url.pathname));
    calls.push(side + ' ' + url.pathname);
    await delay(rtt);
    return Response.json({ requestId: 'request-baseline', data: url.pathname.endsWith('/current') ? session
      : { user, session, loginMethods: [], passwordEnabled: false, platformCapabilities: [] } });
  };
  let record = null;
  const manager = createAccountSessionManager(config, { fetch: peer('host'), storage: {
    read: () => structuredClone(record), write: next => { record = structuredClone(next); },
  } });
  const control = { assertCurrent() {}, signal: new AbortController().signal };
  await manager.completeLogin(manager.beginLogin(control), tokens, control);
  return { config, calls, workerAuth: peer('worker'), authority: { ...control, accessToken: () => manager.accessToken(control) }, close: () => manager.close() };
}
