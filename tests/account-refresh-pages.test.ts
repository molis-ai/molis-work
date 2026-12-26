import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountRefreshPages } from '@molis-ai/molis-work-app-local-host/testing';
import {accountRefreshFixture,accountProbeCore} from './fixtures/account-refresh.js';

function account() {
  const controller = new AbortController();
  return { controller, lease: { signal: controller.signal, assertCurrent() { assert.equal(controller.signal.aborted, false, 'old account lease'); } } };
}
const forbidden = { code: 'actions.forbidden' };

test('ASR-04 V2U-07 a delayed cancellation for an older preparation cannot cancel a newer real Auth v1 login attempt', async t => {
  const f=await accountRefreshFixture(t,accountProbeCore);
  try {
    await f.login('alice');
    await f.begin('bob');
    const old=(await f.status()).preparation.id as string;
    assert.equal((await f.request('/api/personal/prepare?action=cancel&page=account-refresh-page&id='+old,'POST')).status,200);
    assert.equal((await f.status()).loginPending,false);
    const next=await f.begin('carol');
    const current=(await f.status()).preparation.id as string;
    assert.notEqual(current,old);
    assert.equal((await f.request('/api/personal/prepare?action=cancel&page=account-refresh-page&id='+old,'POST')).status,200);
    const unchanged=await f.status();
    assert.equal(unchanged.loginPending,true,'stale cancellation cannot revoke the new Auth transaction');
    assert.equal(unchanged.preparation.id,current,'stale cancellation cannot remove the new preparation');
    assert.equal((await f.complete(next)).status,200);
    assert.equal((await f.status()).identity.userId,'carol','the newer real exchange can still complete');
  } finally { await f.close(); }
});

test('ASR-04 every current page acknowledges; only the owner may commit the matching intent once', t => {
  const pages = new AccountRefreshPages(), a = account(), outsider = account();
  t.after(() => pages.close());
  pages.register('owner', a.lease); pages.register('other', a.lease); pages.register('outsider', outsider.lease);
  const current = pages.start('owner', a.lease, 'switch');
  assert.equal(pages.snapshot(outsider.lease), null);
  assert.throws(() => pages.acknowledge('owner', outsider.lease, current.id), forbidden);
  assert.throws(() => pages.acknowledge('outsider', outsider.lease, current.id), forbidden);
  assert.throws(() => pages.acknowledge('owner', a.lease, 'old-id'), forbidden);
  assert.equal(pages.acknowledge('owner', a.lease, current.id).ready, false);
  assert.throws(() => pages.requirePrepared('owner', a.lease, current.id, 'switch'), forbidden);
  assert.equal(pages.acknowledge('other', a.lease, current.id).ready, true);
  assert.throws(() => pages.requirePrepared('other', a.lease, current.id, 'switch'), forbidden);
  assert.throws(() => pages.requirePrepared('owner', a.lease, current.id, 'logout'), forbidden);
  pages.requirePrepared('owner', a.lease, current.id, 'switch');
  assert.throws(() => pages.requirePrepared('owner', a.lease, current.id, 'switch'), forbidden);
  assert.throws(() => pages.acknowledge('owner', a.lease, current.id), forbidden);
  assert.throws(() => pages.register('late', a.lease), forbidden, 'a new unsaved page cannot join after the commit barrier');
});

test('ASR-04 a page arriving before commit joins the preparation and must acknowledge its own drafts', t => {
  const pages = new AccountRefreshPages(), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease);
  const current = pages.start('owner', a.lease, 'logout');
  assert.equal(pages.acknowledge('owner', a.lease, current.id).ready, true);
  pages.register('new-page', a.lease);
  assert.equal(pages.snapshot(a.lease)?.ready, false);
  assert.throws(() => pages.requirePrepared('owner', a.lease, current.id, 'logout'), forbidden);
  assert.equal(pages.acknowledge('new-page', a.lease, current.id).ready, true);
  pages.requirePrepared('owner', a.lease, current.id, 'logout');
});

test('ASR-04 disconnected required pages cancel preparation; a remaining page can retry without revoking its account', t => {
  const pages = new AccountRefreshPages(), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease); pages.register('other', a.lease);
  const unsubscribe = pages.subscribe('other', () => {});
  const current = pages.start('owner', a.lease, 'switch');
  pages.acknowledge('owner', a.lease, current.id);
  unsubscribe();
  assert.equal(pages.snapshot(a.lease), null);
  assert.throws(() => pages.acknowledge('other', a.lease, current.id), forbidden);
  pages.leave('other', a.lease);
  const retry = pages.start('owner', a.lease, 'switch');
  assert.notEqual(retry.id, current.id);
  assert.equal(pages.acknowledge('owner', a.lease, retry.id).ready, true);
  a.lease.assertCurrent();
});

test('ASR-04 preparation timeout cancels without changing the account or accepting late acknowledgments', async t => {
  const pages = new AccountRefreshPages(5), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease);
  const current = pages.start('owner', a.lease, 'switch');
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(pages.snapshot(a.lease), null);
  assert.throws(() => pages.acknowledge('owner', a.lease, current.id), forbidden);
  a.lease.assertCurrent();
});

test('ASR-03 revocation removes old page memberships and preparation without lending them the next lease', t => {
  const pages = new AccountRefreshPages(), a = account(), b = account(); t.after(() => pages.close());
  pages.register('page', a.lease);
  const events: string[] = [];
  pages.subscribe('page', event => events.push(event.type));
  const current = pages.start('page', a.lease, 'switch');
  pages.acknowledge('page', a.lease, current.id);
  a.controller.abort();
  assert.ok(events.includes('revoked'));
  assert.throws(() => pages.snapshot(a.lease), /old account lease/u);
  assert.equal(pages.snapshot(b.lease), null);
  pages.register('page', b.lease);
  assert.throws(() => pages.acknowledge('page', b.lease, current.id), forbidden);
  const next = pages.start('page', b.lease, 'logout');
  assert.equal(pages.acknowledge('page', b.lease, next.id).ready, true);
});

test('ASR-03 a delayed old stream close cannot cancel the next lease preparation for a reused page id', t => {
  const pages = new AccountRefreshPages(), a = account(), b = account(); t.after(() => pages.close());
  pages.register('page', a.lease);
  const oldUnsubscribe = pages.subscribe('page', () => {});
  a.controller.abort();
  pages.register('page', b.lease);
  const current = pages.start('page', b.lease, 'switch');
  pages.acknowledge('page', b.lease, current.id);
  oldUnsubscribe();
  assert.equal(pages.snapshot(b.lease)?.id, current.id);
  pages.requirePrepared('page', b.lease, current.id, 'switch');
});

test('ASR-04 failed initial event delivery leaves no listener that poisons a later retry', t => {
  const pages = new AccountRefreshPages(), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease);
  let brokenCalls = 0;
  assert.throws(() => pages.subscribe('owner', () => { brokenCalls++; throw new Error('closed response'); }), /closed response/u);
  pages.subscribe('owner', () => {});
  const current = pages.start('owner', a.lease, 'switch');
  assert.equal(pages.acknowledge('owner', a.lease, current.id).ready, true);
  assert.equal(brokenCalls, 1, 'the failed initial listener was removed');
});

test('ASR-04 broadcast failure cancels preparation rather than accepting a page that never received it', t => {
  const pages = new AccountRefreshPages(), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease);
  let calls = 0;
  const unsubscribe = pages.subscribe('owner', () => { if (++calls > 1) throw new Error('response lost'); });
  assert.throws(() => pages.start('owner', a.lease, 'switch'), forbidden);
  assert.equal(pages.snapshot(a.lease), null);
  unsubscribe();
  assert.equal(pages.start('owner', a.lease, 'switch').ready, false);
});

for (const reason of ['cancel', 'leave', 'disconnect'] as const) test(`ASR-04 ${reason} during OAuth cancels the attempt before pages are told to resume`, t => {
  const a = account(), order: string[] = [];
  let pendingOAuth = true;
  const pages = new AccountRefreshPages(30_000, () => { order.push('cancel-login'); pendingOAuth = false; });
  t.after(() => pages.close());
  pages.register('owner', a.lease);
  const unsubscribe = pages.subscribe('owner', event => { if (event.type === 'cancelled') { assert.equal(pendingOAuth, false); order.push('resume'); } });
  const current = pages.start('owner', a.lease, 'switch');
  pages.acknowledge('owner', a.lease, current.id);
  pages.requirePrepared('owner', a.lease, current.id, 'switch');
  if (reason === 'cancel') pages.cancel('owner', a.lease, current.id);
  else if (reason === 'leave') pages.leave('owner', a.lease);
  else unsubscribe();
  assert.deepEqual(order, reason === 'disconnect' ? ['cancel-login'] : ['cancel-login', 'resume']);
  assert.equal(pages.snapshot(a.lease), null);
  assert.throws(() => pages.requirePrepared('owner', a.lease, current.id, 'switch'), forbidden);
  a.lease.assertCurrent();
  pages.register('new-page', a.lease);
  assert.equal(pages.start('new-page', a.lease, 'switch').ready, false, 'the same account remains usable after cancelling OAuth');
});


test('WUA-35 reconnect bindings survive a transport loss but refuse another lease and A-to-B-to-A', t => {
  const pages = new AccountRefreshPages(), a = account(), b = account(), nextA = account();
  t.after(() => pages.close());
  const binding = pages.register('page', a.lease);
  const disconnect = pages.subscribe('page', () => {});
  disconnect();
  pages.connection('page', a.lease, binding);
  assert.throws(() => pages.connection('page', a.lease, 'forged'), forbidden);
  assert.throws(() => pages.connection('page', b.lease, binding), forbidden);
  a.controller.abort();
  pages.register('page', b.lease);
  assert.throws(() => pages.connection('page', b.lease, binding), forbidden);
  b.controller.abort();
  const next = pages.register('page', nextA.lease);
  assert.notEqual(next, binding);
  assert.throws(() => pages.connection('page', nextA.lease, binding), forbidden);
  pages.connection('page', nextA.lease, next);
});

test('WUA-35 a late registration cannot resurrect a departed page or block the next logout', t => {
  const pages = new AccountRefreshPages(), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease);
  pages.leave('not-yet-registered', a.lease);
  assert.throws(() => pages.register('not-yet-registered', a.lease), forbidden);
  const binding = pages.register('leaving', a.lease);
  pages.leave('leaving', a.lease);
  assert.throws(() => pages.register('leaving', a.lease), forbidden);
  assert.throws(() => pages.connection('leaving', a.lease, binding), forbidden);
  const preparation = pages.start('owner', a.lease, 'logout');
  assert.equal(pages.acknowledge('owner', a.lease, preparation.id).ready, true);
  pages.requirePrepared('owner', a.lease, preparation.id, 'logout');
});

test('ASR-04 V2U-07 a page whose stream died without leave cannot block a retry after the preparation timeout', async t => {
  const pages = new AccountRefreshPages(5), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease); pages.register('crashed', a.lease);
  const unsubscribe = pages.subscribe('crashed', () => {});
  unsubscribe(); // the tab crashed: its stream closed and it never sends leave
  const blocked = pages.start('owner', a.lease, 'switch');
  assert.equal(pages.acknowledge('owner', a.lease, blocked.id).ready, false, 'a just-disconnected page still owes its acknowledgement');
  await new Promise(resolve => setTimeout(resolve, 15)); // the preparation times out
  assert.equal(pages.snapshot(a.lease), null);
  const retry = pages.start('owner', a.lease, 'switch');
  assert.equal(pages.acknowledge('owner', a.lease, retry.id).ready, true, 'the timed-out crashed page no longer blocks the retry');
  assert.throws(() => pages.acknowledge('crashed', a.lease, retry.id), forbidden, 'a dropped page is not part of the new preparation');
  a.lease.assertCurrent();
});

test('ASR-04 V2U-07 a stream gone past the reconnect window is not required at start', t => {
  let now = 0;
  const pages = new AccountRefreshPages(30_000, () => {}, () => now), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease); pages.register('crashed', a.lease);
  const unsubscribe = pages.subscribe('crashed', () => {});
  unsubscribe();
  now += 15_001; // colder than EventSource's 10 s maximum backoff: the document is gone
  const current = pages.start('owner', a.lease, 'switch');
  assert.equal(pages.acknowledge('owner', a.lease, current.id).ready, true, 'a long-dead stream cannot block a switch');
  a.lease.assertCurrent();
});

test('ASR-04 V2U-07 a revived page rejoins the live preparation instead of being dropped for good', t => {
  let now = 0;
  const pages = new AccountRefreshPages(30_000, () => {}, () => now), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease); pages.register('revived', a.lease);
  const unsubscribe = pages.subscribe('revived', () => {});
  unsubscribe(); now += 15_001;
  const current = pages.start('owner', a.lease, 'switch');
  pages.acknowledge('owner', a.lease, current.id);
  pages.subscribe('revived', () => {}); // bfcache restore or a reconnect after the drop
  assert.equal(pages.acknowledge('revived', a.lease, current.id).ready, true, 'a page that came back must acknowledge like every live participant');
  pages.requirePrepared('owner', a.lease, current.id, 'switch');
});

test('ASR-04 V2U-07 a connection lost during preparation keeps the page required for the immediate retry', t => {
  const pages = new AccountRefreshPages(), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease); pages.register('other', a.lease);
  const unsubscribe = pages.subscribe('other', () => {});
  const current = pages.start('owner', a.lease, 'switch');
  pages.acknowledge('owner', a.lease, current.id);
  unsubscribe(); // one EventSource connection lost: the preparation is cancelled, the page itself is still alive
  assert.equal(pages.snapshot(a.lease), null);
  const retry = pages.start('owner', a.lease, 'switch');
  assert.equal(pages.acknowledge('owner', a.lease, retry.id).ready, false, 'a page disconnected a moment ago still owes its drafts, so a network blip cannot skip them');
  assert.equal(pages.acknowledge('other', a.lease, retry.id).ready, true);
  pages.requirePrepared('owner', a.lease, retry.id, 'switch');
});

test('ASR-04 V2U-07 a connection lost during preparation and still gone after the reconnect window is not required', t => {
  let now = 0;
  const pages = new AccountRefreshPages(30_000, () => {}, () => now), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease); pages.register('other', a.lease);
  const unsubscribe = pages.subscribe('other', () => {});
  pages.start('owner', a.lease, 'switch');
  unsubscribe();
  now += 15_001; // the page never reconnected: the next start may treat it as crashed
  const current = pages.start('owner', a.lease, 'switch');
  assert.equal(pages.acknowledge('owner', a.lease, current.id).ready, true, 'a stream gone past the reconnect window cannot block the switch');
});

test('ASR-04 V2U-07 a first event delivery failure is still a disconnect, not a permanently required page', async t => {
  const pages = new AccountRefreshPages(5), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease); pages.register('broken', a.lease);
  assert.throws(() => pages.subscribe('broken', () => { throw new Error('closed response'); }), /closed response/u);
  const blocked = pages.start('owner', a.lease, 'switch');
  assert.equal(pages.acknowledge('owner', a.lease, blocked.id).ready, false, 'the page whose first delivery failed is still part of this preparation');
  await new Promise(resolve => setTimeout(resolve, 15)); // the preparation times out
  assert.equal(pages.snapshot(a.lease), null);
  const retry = pages.start('owner', a.lease, 'switch');
  assert.equal(pages.acknowledge('owner', a.lease, retry.id).ready, true, 'the failed page is not required forever after its delivery failed');
  a.lease.assertCurrent();
});

test('R-17 a page out of sight with nothing unsaved lets its stream go and is not waited for until it is back', t => {
  const pages = new AccountRefreshPages(), a = account(); t.after(() => pages.close());
  pages.register('owner', a.lease); const binding = pages.register('resting', a.lease);
  const unsubscribe = pages.subscribe('resting', () => {});
  pages.rest('resting', a.lease); unsubscribe();
  const alone = pages.start('owner', a.lease, 'switch');
  assert.equal(pages.acknowledge('owner', a.lease, alone.id).ready, true, 'it owes nothing at once, not only after the reconnect window');
  pages.cancel('owner', a.lease, alone.id);
  // Looked at again: the same registration takes part as before.
  assert.equal(pages.register('resting', a.lease), binding);
  pages.connection('resting', a.lease, binding);
  pages.subscribe('resting', () => {});
  const both = pages.start('owner', a.lease, 'switch');
  assert.equal(pages.acknowledge('owner', a.lease, both.id).ready, false);
  assert.throws(() => pages.rest('resting', a.lease), forbidden, 'a page a preparation waits for cannot leave it');
  assert.equal(pages.acknowledge('resting', a.lease, both.id).ready, true);
});
