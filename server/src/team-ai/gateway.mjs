import {boundedText} from '../ai-gateway/admission.mjs';
import {guardObjectName, isValidGatewayId} from '../ai-gateway/identity.mjs';
import {GatewayError} from './bindings.mjs';

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/u;

export function aiAccessRequest(request) {
  const headers = new Headers();
  for (const key of ['Authorization','X-Molis-Team-Id','X-Molis-Project-Id','X-Molis-Project-Source','X-Molis-Source-Through','CF-Connecting-IP']) {
    if (request.headers.has(key)) headers.set(key, request.headers.get(key));
  }
  return new Request(new URL('/internal/team/ai/access', request.url), {headers, method:'POST'});
}

export function sameAccess(original, current) {
  return original && current && original.space===current.space && original.userId===current.userId
    && JSON.stringify(original.subject)===JSON.stringify(current.subject) && original.material===current.material
    && JSON.stringify(original.versions)===JSON.stringify(current.versions);
}

export function reply(body, status = 200) {
  return Response.json(body, {status, headers:{'Cache-Control':'private, no-store'}});
}

// Standalone Cloudflare Worker mirror of `@molis-ai/molis-work-contracts/platform/sensitive-keys`
// (C-02 / Decision 90 one-way floor veto; Miniflare bundles `server/src/team-ai/` without workspace
// package resolution). Core credential rules stay parity-tested against `tests/fixtures/sensitive-keys.json`.
const SENSITIVE_KEY_MAX_DEPTH = 100;
const SENSITIVE_AI_KEYS = new Set([
  'accesstoken', 'accesstokens', 'refreshtoken', 'refreshtokens', 'idtoken', 'idtokens',
  'sessiontoken', 'sessiontokens', 'authtoken', 'authtokens', 'csrftoken', 'csrftokens',
  'xsrftoken', 'xsrftokens', 'apikey', 'apikeys', 'clientsecret', 'clientsecrets',
  'secretkey', 'secretkeys', 'privatekey', 'privatekeys', 'sshkey', 'sshkeys',
  'signingkey', 'signingkeys', 'encryptionkey', 'encryptionkeys', 'masterkey', 'masterkeys',
  'sessionid', 'sessionids', 'password', 'passwords', 'passwd', 'token', 'tokens',
  'secret', 'secrets', 'authorization', 'authheader', 'authheaders', 'cookie', 'cookies',
  'setcookie', 'bearer', 'bearers', 'credential', 'credentials', 'secretref', 'secretrefs',
  'jwt', 'jwts', 'operationproof', 'resetproof', 'newidentityproof', 'verificationproof',
  'initiatorproof', 'refreshproof', 'codeverifier', 'codeverifiers', 'passcode', 'passcodes',
  'otp', 'otps', 'xauthtoken', 'xapikey',
  // Team AI identity/authority spoofing, billing/tool, and personal-asset keys
  'userid', 'actoruserid', 'owneruserid', 'subjectuserid', 'publisheruserid',
  'displayname', 'tenantid', 'spaceid', 'role', 'myrole', 'grants', 'permissions',
  'attachments', 'tools', 'remotedeviceid', 'amount', 'segments', 'owner', 'billing', 'product',
  'personalmemory', 'personalmemoryref', 'personalmemoryrefs', 'memory', 'memoryref', 'memoryrefs',
  'personalasset', 'personalkey', 'directorygrant', 'localdirectorygrant', 'externalsession',
]);
const SENSITIVE_AI_SUBSTRINGS = [
  'accesstoken', 'refreshtoken', 'idtoken', 'sessiontoken', 'authtoken', 'csrftoken', 'xsrftoken',
  'apikey', 'clientsecret', 'secretkey', 'privatekey', 'sshkey', 'signingkey', 'encryptionkey',
  'masterkey', 'sessionid', 'password', 'authorization',
];
const SENSITIVE_AI_TOKENS = new Set([
  'token', 'tokens', 'secret', 'secrets', 'password', 'passwords', 'passwd', 'authorization',
  'privatekey', 'clientsecret', 'apikey', 'sshkey', 'signingkey', 'credential', 'credentials',
  'cookie', 'cookies', 'bearer', 'bearers', 'passcode', 'passcodes', 'otp', 'otps',
  'jwt', 'jwts', 'proof', 'proofs',
]);

export function isSensitiveTeamAiKey(key) {
  const compact = key.toLowerCase().replace(/[^a-z0-9]/gu, '');
  if (SENSITIVE_AI_KEYS.has(compact) || compact.endsWith('proof') || compact.endsWith('proofs')) return true;
  if (SENSITIVE_AI_SUBSTRINGS.some(needle => compact.includes(needle))) return true;
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/gu)
    .filter(Boolean);
  return tokens.some(token => SENSITIVE_AI_TOKENS.has(token));
}

function visitSensitiveTeamAiKey(value, depth, seen, cleanAtDepth) {
  // R8: L5 physical recursion bound matching sync-journal and server/src/validation.rs (100).
  if (depth > SENSITIVE_KEY_MAX_DEPTH) return true;
  if (value === null || typeof value !== 'object') return false;
  if (seen.has(value)) return true;
  const verifiedDepth = cleanAtDepth.get(value);
  if (verifiedDepth !== undefined && depth <= verifiedDepth) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.some(item => visitSensitiveTeamAiKey(item, depth + 1, seen, cleanAtDepth))) return true;
    } else if (Object.keys(value).some(key => isSensitiveTeamAiKey(key) || visitSensitiveTeamAiKey(value[key], depth + 1, seen, cleanAtDepth))) {
      return true;
    }
  } finally {
    seen.delete(value);
  }
  cleanAtDepth.set(value, depth);
  return false;
}

export function containsSensitiveTeamAiKey(value) {
  return visitSensitiveTeamAiKey(value, 0, new Set(), new Map());
}

async function input(request, cancel) {
  const {text} = await boundedText(request, 530000, () => new GatewayError(413, 'ITEM_TOO_LARGE'));
  const value = JSON.parse(text);
  const allowed = cancel ? ['requestId'] : ['requestId', 'prompt', 'system', 'maxOutputTokens', 'taskId', 'promptId'];
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || typeof value.requestId !== 'string' || !REQUEST_ID_RE.test(value.requestId)
      || (!cancel && (typeof value.prompt !== 'string' || !value.prompt.trim()))
      || (value.system !== undefined && typeof value.system !== 'string')
      || (value.maxOutputTokens !== undefined && !(Number.isSafeInteger(value.maxOutputTokens) && value.maxOutputTokens > 0))
      || (!cancel && value.taskId !== undefined && value.taskId !== null && !isValidGatewayId(value.taskId))
      || (!cancel && value.promptId !== undefined && typeof value.promptId !== 'string')
      || Object.keys(value).some(key => !allowed.includes(key) && (cancel || isSensitiveTeamAiKey(key) || containsSensitiveTeamAiKey(value[key])))) {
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
      const {userId,teamId,displayName,accessRevision}=actor;
      return reply({userId,teamId,displayName,accessRevision});
    }
    const cancel = path.endsWith('/cancel');
    let body;
    try { body = await input(request, cancel); }
    catch (error) { return reply({error:error instanceof GatewayError ? error.code : 'INVALID_TEAM_AI_INPUT'}, error?.status ?? 400); }

    const checked = aiAccessRequest(request);
    if (actor.material && !cancel) {
      // Recheck the original messages even when other members keep chatting.
      if (actor.material.through) checked.headers.set('X-Molis-Source-Through', String(actor.material.through));
      body.prompt=JSON.stringify({question:body.prompt,source:actor.material.source,material:actor.material.items});
      delete actor.material;
    }
    // Four-tuple identity: (owner_kind=TENANT, owner_id=team, actor_user_id, request_id).
    const scope = guardObjectName({ownerKind:'TENANT', ownerId:actor.teamId, actorUserId:actor.userId, requestId:body.requestId});
    const id = env.TEAM_AI_INVOCATIONS.idFromName(scope);
    const invocation = env.TEAM_AI_INVOCATIONS.get(id);
    const result = await invocation.fetch(new Request('https://team-ai.internal/' + (cancel ? 'cancel' : 'invoke'), {
      method:'POST', headers:checked.headers, body:JSON.stringify({...body, actor}), signal:request.signal,
    }));
    if (!result.ok || cancel) return result;
    const current = await admit(checked);
    if (current.ok) {
      const subject = await current.json();
      if (subject.teamId === actor.teamId && subject.userId === actor.userId
          && subject.accessRevision === actor.accessRevision && sameAccess(actor.proof,subject.proof)) return result;
    }
    // A definitive denial after settlement must invalidate the replay as well as this response.
    if (current.ok || current.status === 403) {
      const discarded = await invocation.fetch(new Request('https://team-ai.internal/discard', {
        method:'POST', body:JSON.stringify({proof:actor.proof}),
      }));
      if (!discarded.ok) return discarded;
    }
    return current.ok ? reply({error:'TEAM_ACCESS_DENIED'}, 403) : current;
  } catch {
    return reply({error:'TEAM_AI_SERVICE_UNAVAILABLE'}, 503);
  }
}
