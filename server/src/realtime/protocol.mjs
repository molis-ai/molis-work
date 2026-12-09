export function roomKey(env, tenant, channel, room) {
  return JSON.stringify([env.AUTH_ORIGIN, env.APPLICATION_ID, tenant, channel, room]);
}

export function accessRequest(request, {write, ai, join} = {}) {
  const url = new URL('/internal/realtime/access', request.url);
  const headers = new Headers();
  for (const key of ['Authorization', 'X-Molis-Team-Id', 'CF-Connecting-IP']) {
    const value = request.headers.get(key);
    if (value !== null) headers.set(key, value);
  }
  if (join) url.searchParams.set('join', '1');
  if (ai) url.searchParams.set('ai', '1');
  return new Request(url, {method:write ? 'POST' : 'GET', headers});
}

export function participant(peer, ai = false) {
  const {id, userId} = peer;
  return ai ? {id:id + '/ai', userId, kind:'ai', initiator:userId} : {id, userId, kind:'human'};
}
