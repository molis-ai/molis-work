import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { TEAM_ID_HEADER } from '@molis-ai/molis-work-contracts/platform/storage';
import { invokeManaged, readTeamAiAccess } from '../apps/local-host/dist/team-ai.js';
import { handleTeamMemoryHttp } from '../apps/local-host/dist/team-memory-http.js';
import { readTeamStatus, TeamAccessRevoked } from '../apps/local-host/dist/team-spaces.js';

function useCloud(t: TestContext) {
  const previous = process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN = 'https://sync.invalid';
  t.after(() => {
    if (previous === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN = previous;
  });
}

function authorityFixture() {
  const rejected: Array<string | undefined> = [];
  const page = new AbortController();
  const account = new AbortController();
  const lease = {
    userId:'alice', authOrigin:'https://auth.invalid', applicationId:'work', signal:account.signal,
    assertCurrent() { account.signal.throwIfAborted(); },
    async accessToken(token?: string) {
      account.signal.throwIfAborted();
      rejected.push(token);
      return token === 'initial' ? 'refreshed' : 'initial';
    },
  };
  const authority = {lease, teamId:'team', assertCurrent() { page.signal.throwIfAborted(); }};
  return {authority, account, page, rejected};
}

test('team AI refreshes once with the same request body and localizes non-JSON upstream errors', async t => {
  useCloud(t);
  const {authority, page, rejected} = authorityFixture();
  const input = {requestId:'work-1',prompt:'question'};
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.get(TEAM_ID_HEADER),'team');
    if (fail) return new Response('<html>internal message</html>',{status:401});
    assert.deepEqual(JSON.parse(String(init.body)),input);
    return headers.get('authorization') === 'Bearer initial'
      ? new Response('<html>token expired</html>',{status:401})
      : Response.json({requestId:'work-1',actorUserId:'alice',teamId:'team',text:'answer',label:'AI'});
  });
  assert.equal((await invokeManaged(authority,input,page.signal)).text,'answer');
  assert.deepEqual(rejected,[undefined,'initial']);
  fail = true;
  await assert.rejects(readTeamAiAccess(authority,page.signal),{code:'actions.unavailable'});
  assert.deepEqual(rejected,[undefined,'initial',undefined,'initial']);
});

test('only an invocation sent under the same account can be cancelled after its page closes', async t => {
  useCloud(t);
  for (const stop of ['page','account'] as const) await t.test(stop, async t => {
    const fixture = authorityFixture();
    const sent = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const calls: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
      const {pathname} = new URL(url);
      calls.push(pathname);
      const body = JSON.parse(String(init.body));
      assert.equal(new Headers(init.headers).get(TEAM_ID_HEADER),'team');
      if (pathname === '/v1/team/ai/cancel') {
        assert.deepEqual(body,{requestId:'work-1'});
        assert.equal(init.signal?.aborted,false);
        cancelled.resolve();
        return Response.json({actorUserId:'alice',teamId:'team',...body});
      }
      assert.equal(pathname,'/v1/team/ai/invoke');
      const closed = new Promise<never>((_resolve,reject) =>
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason),{once:true}));
      sent.resolve();
      return closed;
    });
    const pending = invokeManaged(fixture.authority,{requestId:'work-1',prompt:'question'},fixture.page.signal);
    await sent.promise;
    fixture[stop].abort();
    await assert.rejects(pending, {name: 'AbortError'});
    if (stop === 'page') {
      await cancelled.promise;
      assert.deepEqual(calls,['/v1/team/ai/invoke','/v1/team/ai/cancel']);
    } else {
      assert.deepEqual(calls,['/v1/team/ai/invoke']);
      assert.deepEqual(fixture.rejected,[undefined]);
    }
  });
  await t.test('before dispatch', async t => {
    const {authority, page} = authorityFixture();
    const tokenRequested = Promise.withResolvers<void>();
    const token = Promise.withResolvers<string>();
    t.mock.method(authority.lease, 'accessToken', () => {
      tokenRequested.resolve();
      return token.promise;
    });
    const send = t.mock.method(globalThis, 'fetch', async () => assert.fail('An unsent invocation cannot be cancelled'));
    const pending = invokeManaged(authority,{requestId:'work-1',prompt:'question'},page.signal);
    await tokenRequested.promise;
    page.abort();
    token.resolve('initial');
    await assert.rejects(pending, {name: 'AbortError'});
    assert.equal(send.mock.callCount(),0);
  });
});

test('team Memory refreshes a write once and hides malformed gateway responses', async t => {
  useCloud(t);
  const {authority, rejected} = authorityFixture();
  const server = createServer((req,res) => {
    void handleTeamMemoryHttp(req,res,new URL(req.url ?? '/','http://localhost'),authority);
  }).listen(0,'127.0.0.1');
  t.after(() => server.close());
  await once(server,'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const body = {teamId:'team',clientId:'memory-1',text:'Project decision',confirmed:true};
  const realFetch = globalThis.fetch;
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (url: URL | string, init: RequestInit) => {
    if (new URL(url).origin !== 'https://sync.invalid') return realFetch(url,init);
    if (fail) return new Response('<html>private gateway error</html>',{status:502});
    assert.equal(new URL(url).pathname,'/v1/team-memory/publish');
    assert.deepEqual(JSON.parse(String(init.body)),body);
    return new Headers(init.headers).get('authorization') === 'Bearer initial'
      ? new Response(null,{status:401}) : Response.json({id:'publication'});
  });
  const post = () => fetch('http://127.0.0.1:' + address.port + '/api/team-memory/publish',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  });
  const published = await post();
  assert.equal(published.status,200);
  assert.deepEqual(await published.json(),{id:'publication'});
  assert.deepEqual(rejected,[undefined,'initial']);
  fail = true;
  const unavailable = await post();
  assert.equal(unavailable.status,503);
  assert.deepEqual(await unavailable.json(),{error:'TEAM_MEMORY_UNAVAILABLE'});
  assert.deepEqual(rejected,[undefined,'initial',undefined]);
});

test('team status handles non-JSON refusals and preserves explicit revocation', async t => {
  useCloud(t);
  const {authority} = authorityFixture();
  let revoke = false;
  t.mock.method(globalThis, 'fetch', async () => revoke
    ? Response.json({error:'TEAM_SEAT_REVOKED'},{status:403})
    : new Response('<html>gateway error</html>',{status:502}));
  await assert.rejects(readTeamStatus(authority.lease,authority.teamId), {message:'SYNC_TEAM_UNAVAILABLE'});
  revoke = true;
  await assert.rejects(readTeamStatus(authority.lease,authority.teamId), TeamAccessRevoked);
});
