// Each subsequent admission revalidates membership, including inside the cache TTL.
const authorities = new WeakMap();
const ttl = 30_000;
const capabilities = [
  'work.project.create', 'work.project.delete', 'work.plugin.manage', 'work.approval.decide',
  'work.memory.manage', 'work.im.read', 'work.im.post', 'work.im.share.manage', 'work.sync.use',
  'work.sync.restore', 'work.sync.purge', 'work.ai.invoke', 'work.ai.policy',
];
const roles = ['OWNER', 'ADMIN', 'MEMBER', 'SELF'];
const version = value => Number.isSafeInteger(value) && value >= 0;

function policy(data) {
  if (data?.scopeId !== 'molis-work' || !version(data.policyVersion)
      || !capabilities.every(cap => roles.every(role => ['ALL','SELF','NONE'].includes(data.grants?.[cap]?.[role])))) {
    throw new Error('Invalid Auth role policy');
  }
  return data;
}

function membership(data, tenant) {
  if (data?.tenantId !== tenant || !['ACTIVE','DISABLED'].includes(data.status)
      || !roles.slice(0, 3).includes(data.myRole) || !version(data.membershipVersion)
      || !version(data.version) || typeof data.membershipId !== 'string' || !data.membershipId) {
    throw new Error('Invalid Auth membership');
  }
  return data;
}

async function revalidate(cache, key, member, load, decode, live = false) {
  const now = Date.now();
  const old = cache.get(key);
  if (old?.pending) return old.pending;
  if (!member && !live && old?.expires > now) return old.result;
  const previous = old?.expires > now || !member ? old : undefined;
  const pending = (async () => {
    const response = await load(previous?.etag);
    let result;
    if (response.status === 304 && previous?.etag) {
      result = previous.result;
    } else if (response.status === 200) {
      result = {status: 200, data: decode((await response.json()).data)};
    } else {
      const code = member && [403,404].includes(response.status) ? (await response.json())?.error?.code : undefined;
      return {status: response.status, code};
    }
    const etag = response.headers.get('ETag') ?? (response.status === 304 ? previous.etag : null);
    cache.set(key, {result, etag, expires: Date.now() + ttl});
    return result;
  })();
  cache.set(key, {pending});
  try {
    return await pending;
  } finally {
    if (cache.get(key)?.pending === pending) cache.delete(key);
    for (const [candidate, row] of cache) {
      if (cache.size <= 512) break;
      if (!row.pending) cache.delete(candidate);
    }
  }
}

// A forbidden tenant detail can also mean reauthentication or a policy mismatch. Only
// absence from the caller's complete authoritative list warrants deleting a local replica.
async function confirmedAbsence(origin, bearer, tenant) {
  const url = new URL('/api/v1/tenants', origin);
  url.searchParams.set('limit', '100');
  const cursors = new Set();
  for (;;) {
    const response = await fetch(url, {redirect: 'manual', headers: {Authorization: bearer}});
    if (response.status !== 200) throw new Error('Team list unavailable');
    const page = (await response.json()).data;
    if (!Array.isArray(page?.items) || !page.items.every(row => typeof row?.tenantId === 'string')) {
      throw new Error('Invalid team list');
    }
    if (page.items.some(row => row.tenantId === tenant)) return false;
    if (page.nextCursor === null) return true;
    if (typeof page.nextCursor !== 'string' || !page.nextCursor || cursors.has(page.nextCursor)) {
      throw new Error('Invalid team cursor');
    }
    cursors.add(page.nextCursor);
    url.searchParams.set('cursor', page.nextCursor);
  }
}

export async function teamAuthDocument(env, origin, app, tenant, bearer, tokenHash, livePolicy = false) {
  let cache = authorities.get(env);
  if (!cache) authorities.set(env, cache = new Map());
  if (tenant) {
    const result = await revalidate(cache, JSON.stringify([origin, app, tenant, tokenHash]), true,
      etag => fetch(origin + '/api/v1/tenants/' + encodeURIComponent(tenant), {
        redirect: 'manual', headers: {Authorization: bearer, ...(etag && {'If-None-Match': etag})},
      }), data => membership(data, tenant));
    if ((result.status === 403 && result.code === 'FORBIDDEN' || result.status === 404 && result.code === 'NOT_FOUND')
        && await confirmedAbsence(origin, bearer, tenant)) return JSON.stringify({status: 403, code: 'TEAM_MEMBERSHIP_REVOKED'});
    return JSON.stringify(result);
  }
  if (!env.AuthInternal || !env.AUTH_INTERNAL_SECRET) throw new Error('Internal Auth binding unavailable');
  return JSON.stringify(await revalidate(cache, JSON.stringify([origin, app]), false,
    etag => env.AuthInternal.fetch(new Request(origin + '/internal/v1/role-policies/molis-work', {
      redirect: 'manual', headers: {'X-Molis-Internal-Secret': env.AUTH_INTERNAL_SECRET, ...(etag && {'If-None-Match': etag})},
    })), policy, livePolicy));
}
