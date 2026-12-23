import {guardObjectName, isValidGatewayId} from '../ai-gateway/identity.mjs';
import {GatewayError} from './bindings.mjs';

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/u;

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
  const allowed = cancel ? ['requestId'] : ['prompt','system','maxOutputTokens','taskId','promptId'];
  if (typeof value?.requestId !== 'string' || !REQUEST_ID_RE.test(value.requestId)
      || (!cancel && (typeof value.prompt !== 'string' || !value.prompt.trim()))
      || (value.system !== undefined && typeof value.system !== 'string')
      || (value.maxOutputTokens !== undefined && !(Number.isSafeInteger(value.maxOutputTokens) && value.maxOutputTokens > 0))
      || (!cancel && value.taskId !== undefined && value.taskId !== null && !isValidGatewayId(value.taskId))
      || (!cancel && value.promptId !== undefined && typeof value.promptId !== 'string')
      || Object.keys(value).some(key => key !== 'requestId' && !allowed.includes(key))) {
    throw new GatewayError(400, 'INVALID_TEAM_AI_INPUT');
  }
  return value;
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
    catch (error) { return reply({error:error instanceof GatewayError ? error.code : 'INVALID_TEAM_AI_INPUT'}, error?.status ?? 400); }

    // Four-tuple identity: (owner_kind=TENANT, owner_id=team, actor_user_id, request_id).
    const scope = guardObjectName({ownerKind:'TENANT', ownerId:actor.teamId, actorUserId:actor.userId, requestId:body.requestId});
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
