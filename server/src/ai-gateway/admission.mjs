import {sha256Text} from '../team-content.mjs';
import {GatewayError} from './errors.mjs';

/**
 * [L5-16] One chat request is held whole in the isolate (128 MiB) while it is parsed, metered and
 * sent on, several copies at a time. Past this it is refused before the rest is read.
 */
export const CHAT_BODY_BYTES = 16 * 1024 * 1024;

// The same limiter and the same buckets as `server/src/admission.rs`: a caller has one allowance, whichever entrance.
async function admit(env, key) {
  if (typeof env.SYNC_RATE_LIMIT?.limit !== 'function') throw new GatewayError(503, 'STORAGE_UNAVAILABLE');
  let answer;
  try { answer = await env.SYNC_RATE_LIMIT.limit({key}); }
  catch { throw new GatewayError(503, 'STORAGE_UNAVAILABLE'); }
  if (!answer?.success) throw new GatewayError(429, 'SYNC_RATE_LIMITED', {retryable: true});
}

export async function admitIp(request, env) {
  await admit(env, 'ip:' + await sha256Text(request.headers.get('CF-Connecting-IP') ?? 'unknown'));
}

export async function admitAccount(env, userId) {
  const origin = String(env.AUTH_ORIGIN ?? '').replace(/\/+$/u, '');
  await admit(env, 'account:space_' + await sha256Text(JSON.stringify([origin, env.APPLICATION_ID, userId])));
}

/** Reads a body whole, stopping as soon as it passes `limit` bytes. */
export async function boundedText(request, limit, tooLarge) {
  const reader = request.body?.getReader();
  if (!reader) return {text: '', bytes: 0};
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let bytes = 0, text = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return {text: text + decoder.decode(), bytes};
    bytes += chunk.value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      throw tooLarge();
    }
    text += decoder.decode(chunk.value, {stream: true});
  }
}

/**
 * Whether this member may use the team's AI: the check of `/v1/team/ai/*` (`ai_access` in
 * `server/src/sync/realtime.rs`: rate limits, live identity, role policy, team seat), asked here
 * for the team named in the address. Answers the member it admitted.
 */
export async function admitTeamAi(request, admit, teamId) {
  const headers = new Headers({'X-Molis-Team-Id': teamId});
  for (const name of ['Authorization', 'X-Molis-Project-Id', 'CF-Connecting-IP']) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  let status, body;
  try {
    const response = await admit(new Request(new URL('/internal/team/ai/access', request.url), {method: 'POST', headers}));
    status = response.status;
    body = await response.json();
  } catch { throw new GatewayError(503, 'AUTH_UNAVAILABLE'); }
  if (status === 200) {
    if (typeof body?.userId === 'string' && body.teamId === teamId) return body;
    throw new GatewayError(403, 'FORBIDDEN');
  }
  const code = typeof body?.error === 'string' ? body.error : null;
  if (status === 401) throw new GatewayError(401, 'UNAUTHENTICATED');
  if (status === 429) throw new GatewayError(429, code ?? 'SYNC_RATE_LIMITED', {retryable: true});
  if (status >= 400 && status < 500) throw new GatewayError(403, code ?? 'FORBIDDEN');
  throw new GatewayError(503, code ?? 'AUTH_UNAVAILABLE');
}

export async function proofRevoked(db, proof) {
  if (!proof || typeof proof !== 'object' || typeof proof.space !== 'string'
      || typeof proof.userId !== 'string' || !proof.versions || typeof proof.versions !== 'object') {
    return true;
  }
  const rows = await db.prepare(
    'SELECT scope, version FROM team_revocations WHERE space=? AND user_id=?',
  ).bind(proof.space, proof.userId).all();
  const current = new Map((rows?.results ?? []).map(row => [row.scope, row.version]));
  for (const [scope, expected] of Object.entries(proof.versions)) {
    if (!Number.isSafeInteger(expected)) return true;
    const actual = current.get(scope);
    if (actual !== undefined && actual !== expected) return true;
  }
  return false;
}
