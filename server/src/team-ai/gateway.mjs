import {GatewayError} from './bindings.mjs';

export function aiAccessRequest(request) {
  const headers = new Headers();
  for (const key of ['Authorization','X-Molis-Team-Id','CF-Connecting-IP']) {
    if (request.headers.has(key)) headers.set(key, request.headers.get(key));
  }
  return new Request(new URL('/internal/team/ai/access', request.url), {headers, method:'POST'});
}

export function sameAccess(original, current) {
  return original && current && original.space===current.space && original.userId===current.userId
    && JSON.stringify(original.versions)===JSON.stringify(current.versions);
}

export function reply(body, status = 200) {
  return Response.json(body, {status, headers:{'Cache-Control':'private, no-store'}});
}

const SENSITIVE_AI_KEYS = new Set([
  'accesstoken', 'refreshtoken', 'idtoken', 'sessiontoken', 'authtoken',
  'apikey', 'clientsecret', 'secretkey', 'privatekey', 'password', 'passwd',
  'token', 'secret', 'authorization', 'authheader', 'cookie', 'setcookie',
  'bearer', 'credential', 'credentials', 'secretref', 'passcode', 'otp', 'codeverifier',
  'userid', 'actoruserid', 'owneruserid', 'subjectuserid', 'publisheruserid',
  'displayname', 'tenantid', 'spaceid', 'role', 'myrole', 'grants', 'permissions',
  'attachments', 'tools', 'remotedeviceid', 'amount', 'segments', 'owner', 'billing', 'product',
  'personalmemory', 'personalmemoryref', 'memory', 'memoryref', 'personalkey', 'externalsession',
]);
const SENSITIVE_AI_SUBSTRINGS = [
  'accesstoken', 'refreshtoken', 'idtoken', 'apikey', 'clientsecret',
  'secretkey', 'privatekey', 'password', 'authorization',
];
const SENSITIVE_AI_TOKENS = new Set([
  'token', 'secret', 'password', 'passwd', 'authorization', 'privatekey',
  'clientsecret', 'apikey', 'credential', 'credentials', 'cookie', 'bearer', 'passcode', 'otp',
]);

function isSensitiveTeamAiKey(key) {
  const compact = key.toLowerCase().replace(/[^a-z0-9]/gu, '');
  if (SENSITIVE_AI_KEYS.has(compact) || compact.endsWith('proof')) return true;
  if (SENSITIVE_AI_SUBSTRINGS.some(needle => compact.includes(needle))) return true;
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/gu);
  return tokens.some(token => SENSITIVE_AI_TOKENS.has(token));
}

function containsSensitiveTeamAiKey(value, depth = 0, seen = new Set()) {
  if (value === null || typeof value !== 'object') return false;
  if (depth > 100 || seen.has(value)) return true; // R8: L5 physical recursion bound.
  seen.add(value);
  if (Array.isArray(value)) return value.some(item => containsSensitiveTeamAiKey(item, depth + 1, seen));
  return Object.keys(value).some(key => isSensitiveTeamAiKey(key) || containsSensitiveTeamAiKey(value[key], depth + 1, seen));
}

async function input(request, cancel) {
  const reader = request.body?.getReader();
  if (!reader) throw new GatewayError(400, 'INVALID_TEAM_AI_INPUT');
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let bytes = 0, text = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    bytes += chunk.value.byteLength;
    if (bytes > 530000) {
      await reader.cancel();
      throw new GatewayError(413, 'ITEM_TOO_LARGE');
    }
    text += decoder.decode(chunk.value, {stream:true});
  }
  const value = JSON.parse(text + decoder.decode());
  const allowed = cancel ? ['requestId'] : ['requestId', 'prompt', 'system', 'maxOutputTokens'];
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || typeof value.requestId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value.requestId)
      || (!cancel && (typeof value.prompt !== 'string' || !value.prompt.trim()))
      || (value.system !== undefined && typeof value.system !== 'string')
      || (value.maxOutputTokens !== undefined && !(Number.isSafeInteger(value.maxOutputTokens) && value.maxOutputTokens > 0))
      || Object.keys(value).some(key => !allowed.includes(key) && (isSensitiveTeamAiKey(key) || containsSensitiveTeamAiKey(value[key])))) {
    throw new GatewayError(400, 'INVALID_TEAM_AI_INPUT');
  }
  // Tolerate and strip ordinary forward-compatible unknown keys (3C #15).
  const projected = {};
  for (const key of allowed) {
    if (value[key] !== undefined) projected[key] = value[key];
  }
  return projected;
}

export async function teamAI(request, env, admit) {
  if (request.method !== 'POST') return reply({error:'METHOD_NOT_ALLOWED'}, 405);
  const path = new URL(request.url).pathname;
  if (!['/v1/team/ai/access','/v1/team/ai/invoke','/v1/team/ai/cancel'].includes(path)) return reply({error:'NOT_FOUND'}, 404);
  try {
    const admission = await admit(aiAccessRequest(request));
    if (!admission.ok) return admission;
    const actor = await admission.json();
    if (!actor?.userId || actor.teamId !== request.headers.get('X-Molis-Team-Id')) return reply({error:'TEAM_ACCESS_DENIED'}, 403);
    if (path === '/v1/team/ai/access') {
      const {userId,teamId,displayName}=actor;
      return reply({userId,teamId,displayName});
    }
    const cancel = path.endsWith('/cancel');
    let body;
    try { body = await input(request, cancel); }
    catch (error) { return reply({error:error instanceof GatewayError ? error.message : 'INVALID_TEAM_AI_INPUT'}, error.status ?? 400); }

    const scope = JSON.stringify([env.AUTH_ORIGIN, env.APPLICATION_ID, actor.teamId, actor.userId, body.requestId]);
    const id = env.TEAM_AI_INVOCATIONS.idFromName(scope);
    const result = await env.TEAM_AI_INVOCATIONS.get(id).fetch(new Request('https://team-ai.internal/' + (cancel ? 'cancel' : 'invoke'), {
      method:'POST', headers:aiAccessRequest(request).headers, body:JSON.stringify({...body, actor}), signal:request.signal,
    }));
    if (!result.ok || cancel) return result;
    const current = await admit(aiAccessRequest(request));
    if (!current.ok) return current;
    const subject = await current.json();
    return subject.teamId === actor.teamId && subject.userId === actor.userId && sameAccess(actor.proof,subject.proof) ? result : reply({error:'TEAM_ACCESS_DENIED'}, 403);
  } catch {
    return reply({error:'TEAM_AI_SERVICE_UNAVAILABLE'}, 503);
  }
}
